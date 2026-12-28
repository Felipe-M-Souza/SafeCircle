import { and, eq, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../../infrastructure/database/client.js";
import { pushDeliveries, pushDevices } from "../../infrastructure/database/schema.js";
import {
  fingerprintToken,
  type PushProvider,
  type PushReceipt,
} from "../../infrastructure/push/push-provider.js";
import {
  pushCredentialErrorsTotal,
  pushInvalidTokensTotal,
  pushReceiptsTotal,
  safeLabel,
} from "../../observability/metrics.js";
import {
  DEFAULT_SCHEDULER_BATCH_SIZE,
  OverdueScheduler,
  type Clock,
} from "../../shared/overdue-scheduler.js";

/**
 * Consulta dos recibos de push (ADR 0023).
 *
 * O ticket só diz que a Expo aceitou a mensagem. Credencial do FCM inválida,
 * por exemplo, aparece apenas no recibo: sem esta consulta, um SOS que não
 * chegou a ninguém ficaria registrado como enviado.
 *
 * Não reenvia nada. O recibo pode sair depois da validade do aviso, e repetir
 * um SOS antigo confunde; o erro vira log e métrica para o plantão.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** Espera antes da próxima consulta, pela quantidade de consultas já feitas. */
export const RECEIPT_RECHECK_DELAYS_MS: readonly number[] = [
  2 * MINUTE,
  15 * MINUTE,
  HOUR,
  6 * HOUR,
];
/** A Expo apaga o recibo em 24 h; a última consulta fica antes disso. */
export const RECEIPT_GIVE_UP_MS = 23 * HOUR;
const RECEIPT_EXPIRES_MS = 24 * HOUR;

/** Próxima consulta: espera crescente, sem passar da última útil. */
export function nextReceiptCheckAt(acceptedAt: Date, attempts: number, now: Date): Date {
  const last = RECEIPT_RECHECK_DELAYS_MS.length - 1;
  const delay = RECEIPT_RECHECK_DELAYS_MS[Math.min(attempts, last)] ?? HOUR;
  const deadline = acceptedAt.getTime() + RECEIPT_GIVE_UP_MS;
  // Já na última hora (consulta anterior falhou): insiste em intervalos curtos.
  if (now.getTime() >= deadline) return new Date(now.getTime() + 2 * MINUTE);
  return new Date(Math.min(now.getTime() + delay, deadline));
}

/** O problema é da credencial, não do aparelho: afeta todos os envios. */
export const CREDENTIAL_ERRORS = new Set(["InvalidCredentials", "MismatchSenderId"]);

export interface PushReceiptsDependencies {
  db: Database;
  pushProvider: PushProvider;
  log: FastifyBaseLogger;
}

export interface ResolvedDelivery {
  id: string;
  messageType: string;
  result: "provider_accepted" | "failed" | "invalid_token" | "unknown";
  errorCode?: string;
}

interface DueDelivery {
  id: string;
  pushDeviceId: string;
  tokenFingerprint: string;
  messageType: string;
  ticketId: string;
  acceptedAt: Date;
}

/**
 * Reserva um lote, já adiando a próxima consulta. Se o processo cair depois
 * daqui, a linha volta sozinha. `SKIP LOCKED` evita trabalho dobrado entre
 * instâncias.
 */
async function claimDue(db: Database, now: Date, batchSize: number): Promise<DueDelivery[]> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({
        id: pushDeliveries.id,
        pushDeviceId: pushDeliveries.pushDeviceId,
        tokenFingerprint: pushDeliveries.tokenFingerprint,
        messageType: pushDeliveries.messageType,
        ticketId: pushDeliveries.ticketId,
        acceptedAt: pushDeliveries.acceptedAt,
        receiptAttempts: pushDeliveries.receiptAttempts,
      })
      .from(pushDeliveries)
      .where(
        and(
          eq(pushDeliveries.status, "ACCEPTED"),
          sql`${pushDeliveries.nextCheckAt} <= ${now.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(pushDeliveries.nextCheckAt)
      .limit(batchSize)
      .for("update", { skipLocked: true });

    for (const row of due) {
      await tx
        .update(pushDeliveries)
        .set({
          receiptAttempts: row.receiptAttempts + 1,
          nextCheckAt: nextReceiptCheckAt(row.acceptedAt, row.receiptAttempts, now),
        })
        .where(eq(pushDeliveries.id, row.id));
    }
    return due.flatMap(({ receiptAttempts: _attempts, ticketId, ...row }) =>
      ticketId ? [{ ...row, ticketId }] : [],
    );
  });
}

/**
 * Desativa o aparelho só se ele ainda usa o MESMO token do envio. O token pode
 * ter sido trocado entre o envio e o recibo, e desativar o novo calaria um
 * aparelho que funciona.
 */
async function deactivateIfSameToken(db: Database, delivery: DueDelivery, now: Date) {
  const [device] = await db
    .select({ token: pushDevices.token })
    .from(pushDevices)
    .where(eq(pushDevices.id, delivery.pushDeviceId))
    .limit(1);
  if (!device || fingerprintToken(device.token) !== delivery.tokenFingerprint) return;
  await db
    .update(pushDevices)
    .set({ isActive: false, updatedAt: now })
    .where(and(eq(pushDevices.id, delivery.pushDeviceId), eq(pushDevices.token, device.token)));
}

async function resolve(
  db: Database,
  delivery: DueDelivery,
  receipt: PushReceipt | undefined,
  giveUpMs: number,
  now: Date,
): Promise<ResolvedDelivery | null> {
  const base = { id: delivery.id, messageType: delivery.messageType };
  let resolved: ResolvedDelivery;
  if (receipt?.status === "ok") {
    resolved = { ...base, result: "provider_accepted" };
  } else if (receipt) {
    resolved = {
      ...base,
      result: receipt.status === "invalidToken" ? "invalid_token" : "failed",
      errorCode: receipt.error ?? "UnknownError",
    };
  } else if (now.getTime() - delivery.acceptedAt.getTime() >= giveUpMs) {
    resolved = { ...base, result: "unknown", errorCode: "ReceiptNotFound" };
  } else {
    return null; // Ainda sem recibo: a próxima consulta já está agendada.
  }

  if (resolved.result === "invalid_token") await deactivateIfSameToken(db, delivery, now);

  const status =
    resolved.result === "provider_accepted"
      ? ("PROVIDER_ACCEPTED" as const)
      : resolved.result === "unknown"
        ? ("UNKNOWN" as const)
        : ("FAILED" as const);
  const updated = await db
    .update(pushDeliveries)
    .set({ status, errorCode: resolved.errorCode ?? null, nextCheckAt: null, resolvedAt: now })
    .where(and(eq(pushDeliveries.id, delivery.id), eq(pushDeliveries.status, "ACCEPTED")))
    .returning({ id: pushDeliveries.id });
  return updated.length > 0 ? resolved : null;
}

/** Consulta um lote e devolve só as entregas que tiveram desfecho agora. */
export async function checkDueReceipts(
  deps: PushReceiptsDependencies,
  now: Date,
  batchSize: number,
): Promise<ResolvedDelivery[]> {
  // Provedor sem recibos (noop): não há o que consultar.
  if (!deps.pushProvider.getReceipts) return [];
  const due = await claimDue(deps.db, now, batchSize);
  if (due.length === 0) return [];

  let receipts: PushReceipt[] = [];
  let giveUpMs = RECEIPT_GIVE_UP_MS;
  try {
    receipts = await deps.pushProvider.getReceipts(due.map((delivery) => delivery.ticketId));
  } catch (error) {
    // Sem resposta, o recibo ainda pode existir: insiste até a Expo apagá-lo.
    giveUpMs = RECEIPT_EXPIRES_MS;
    deps.log.warn(
      { event: "push_receipts_unavailable", err: error, pending: due.length },
      "Consulta de recibos de push falhou; nova tentativa agendada",
    );
  }
  const receiptByTicket = new Map(receipts.map((receipt) => [receipt.ticketId, receipt]));

  const resolved: ResolvedDelivery[] = [];
  for (const delivery of due) {
    const item = await resolve(
      deps.db,
      delivery,
      receiptByTicket.get(delivery.ticketId),
      giveUpMs,
      now,
    );
    if (item) resolved.push(item);
  }
  return resolved;
}

function reportResolved(log: FastifyBaseLogger, item: ResolvedDelivery): void {
  const messageType = safeLabel(item.messageType, "unknown");
  pushReceiptsTotal.inc({ message_type: messageType, result: item.result });
  if (item.result === "provider_accepted") return;

  const context = { deliveryId: item.id, messageType, errorCode: item.errorCode };
  if (item.result === "invalid_token") {
    pushInvalidTokensTotal.inc({ message_type: messageType });
    log.info({ event: "push_receipt_invalid_token", ...context }, "Aparelho sem registro de push");
    return;
  }
  if (item.errorCode && CREDENTIAL_ERRORS.has(item.errorCode)) {
    pushCredentialErrorsTotal.inc();
    log.error(
      { event: "push_credentials_rejected", ...context },
      "Credencial de push recusada: as notificações NÃO estão chegando",
    );
    return;
  }
  log.warn(
    { event: "push_receipt_failed", ...context },
    "Push aceito, mas não entregue ao FCM/APNs",
  );
}

export interface PushReceiptCheckerOptions extends PushReceiptsDependencies {
  intervalMs?: number;
  batchSize?: number;
  now?: Clock;
}

export class PushReceiptChecker extends OverdueScheduler<ResolvedDelivery> {
  constructor(options: PushReceiptCheckerOptions) {
    super({
      log: options.log,
      findOverdue: (now, batchSize) => checkDueReceipts(options, now, batchSize),
      onOverdue: (item) => reportResolved(options.log, item),
      describe: (item) => ({ deliveryId: item.id }),
      label: "recibo de push",
      metricName: "push_receipts",
      intervalMs: options.intervalMs,
      batchSize: options.batchSize ?? DEFAULT_SCHEDULER_BATCH_SIZE,
      now: options.now,
    });
  }
}
