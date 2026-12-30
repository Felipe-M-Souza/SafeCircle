import fp from "fastify-plugin";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { routeGroupLabel, securityRateLimitedTotal } from "../observability/metrics.js";
import { newErrorId } from "../observability/request-context.js";
import { AppError, errors, type ErrorCode } from "../shared/errors.js";

interface ErrorResponse {
  code: ErrorCode;
  message: string;
  details?: unknown;
  /** Correlaciona a resposta com os logs do servidor (Phase 9). */
  requestId?: string;
  /** Somente em falhas internas: código de suporte da ocorrência. */
  errorId?: string;
}

/** Erro do PostgreSQL (direto ou embrulhado pelo Drizzle em `cause`). */
function postgresErrorOf(error: unknown): { code?: string; detail?: string } | null {
  for (let current: unknown = error, depth = 0; current && depth < 3; depth += 1) {
    if (typeof current === "object" && "code" in current) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) {
        const detail = (current as { detail?: unknown }).detail;
        return { code, detail: typeof detail === "string" ? detail : undefined };
      }
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * Tratamento de erros centralizado (README §16, Phase 9).
 *
 * - Converte erros conhecidos em códigos estáveis; nunca expõe stack trace nem
 *   mensagem crua do PostgreSQL.
 * - Toda resposta de erro carrega `requestId`; falhas internas carregam também
 *   `errorId`, que aparece no log correspondente (e vira "código de suporte"
 *   no app).
 * - Severidade honesta: erro **esperado** (validação, auth, anti-IDOR,
 *   conflito) não é `error` — é `debug`/`warn`. Só o inesperado é `error`, para
 *   que o sinal de 5xx continue significando alguma coisa.
 */
export const errorHandlerPlugin = fp(
  async (app: FastifyInstance) => {
    const requestIdOf = (request: FastifyRequest): string | undefined =>
      typeof request.id === "string" ? request.id : undefined;

    app.setErrorHandler((error, request, reply) => {
      const requestId = requestIdOf(request);

      if (error instanceof AppError) {
        const body: ErrorResponse = { code: error.code, message: error.message, requestId };
        if (error.details !== undefined) {
          body.details = error.details;
        }
        // Esperado por contrato: não polui o canal de erro.
        request.log.debug(
          { event: "request_failed_expected", errorCode: error.code, statusCode: error.statusCode },
          "Erro de domínio",
        );
        return reply.status(error.statusCode).send(body);
      }

      if (error instanceof ZodError) {
        const body: ErrorResponse = {
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          requestId,
          details: error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        };
        request.log.debug(
          { event: "request_failed_validation", issueCount: error.issues.length },
          "Erro de validação",
        );
        return reply.status(400).send(body);
      }

      const statusCode =
        typeof error === "object" && error !== null && "statusCode" in error
          ? (error as { statusCode?: number }).statusCode
          : undefined;

      // @fastify/rate-limit sinaliza 429.
      if (statusCode === 429) {
        securityRateLimitedTotal.inc({ route_group: routeGroupLabel(request.routeOptions?.url) });
        request.log.warn({ event: "request_rate_limited" }, "Requisição limitada por rate limit");
        return reply.status(429).send({
          code: "RATE_LIMITED",
          message: "Muitas requisições. Tente novamente em instantes.",
          requestId,
        } satisfies ErrorResponse);
      }

      // Erros de validação de JWT / autorização.
      if (statusCode === 401) {
        request.log.debug({ event: "request_unauthorized" }, "Requisição não autenticada");
        return reply
          .status(401)
          .send({ code: "UNAUTHORIZED", message: "Não autenticado.", requestId });
      }

      // Corpo acima do limite (Phase 11): 413 explícito, sem ecoar o corpo.
      if (statusCode === 413) {
        request.log.warn({ event: "request_payload_too_large" }, "Corpo acima do limite");
        const tooLarge = errors.payloadTooLarge();
        return reply
          .status(tooLarge.statusCode)
          .send({ code: tooLarge.code, message: tooLarge.message, requestId });
      }

      // Content-Type que a API não aceita: 415 explícito.
      if (statusCode === 415) {
        request.log.debug({ event: "request_unsupported_media_type" }, "Content-Type recusado");
        const unsupported = errors.unsupportedMediaType();
        return reply
          .status(unsupported.statusCode)
          .send({ code: unsupported.code, message: unsupported.message, requestId });
      }

      // Corpo malformado (parser do Fastify): erro do cliente, nunca 500 — e
      // sem ecoar o corpo recebido.
      if (statusCode === 400) {
        request.log.debug({ event: "request_malformed", statusCode }, "Requisição malformada");
        return reply.status(400).send({
          code: "VALIDATION_ERROR",
          message: "Requisição inválida.",
          requestId,
        } satisfies ErrorResponse);
      }

      // Corridas com a exclusão de grupo (missão 05.03, revisão Codex): o grupo
      // sumiu no meio do pedido (FK para trusted_groups) → o mesmo 404 de um
      // grupo inexistente; deadlock/serialização → 409 que pode ser repetido.
      // Nunca ecoa o detalhe do banco.
      const pg = postgresErrorOf(error);
      if (pg?.code === "23503" && /"trusted_groups"/.test(pg.detail ?? "")) {
        request.log.debug({ event: "request_group_vanished" }, "Grupo excluído durante o pedido");
        const gone = errors.groupNotFound();
        return reply
          .status(gone.statusCode)
          .send({ code: gone.code, message: gone.message, requestId });
      }
      if (pg?.code === "40P01" || pg?.code === "40001") {
        request.log.warn({ event: "request_concurrency_conflict", pgCode: pg.code }, "Conflito");
        const conflict = errors.concurrentUpdateConflict();
        return reply
          .status(conflict.statusCode)
          .send({ code: conflict.code, message: conflict.message, requestId });
      }

      // Qualquer outro erro é interno: logar completo com errorId, responder genérico.
      const errorId = newErrorId();
      request.log.error(
        { event: "request_failed_unexpected", err: error, errorId },
        "Erro não tratado",
      );
      return reply.status(500).send({
        code: "INTERNAL_ERROR",
        message: "Erro interno.",
        requestId,
        errorId,
      } satisfies ErrorResponse);
    });

    // Rota inexistente: mesmo formato dos demais erros (com requestId) e sem
    // ecoar método/URL da requisição, como faz a resposta padrão do Fastify.
    app.setNotFoundHandler((request, reply) => {
      request.log.debug({ event: "route_not_found" }, "Rota não encontrada");
      return reply.status(404).send({
        code: "NOT_FOUND",
        message: "Recurso não encontrado.",
        requestId: requestIdOf(request),
      } satisfies ErrorResponse);
    });
  },
  { name: "safecircle-error-handler" },
);
