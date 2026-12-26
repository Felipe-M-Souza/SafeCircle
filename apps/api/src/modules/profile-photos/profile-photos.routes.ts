import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "../../config/env.js";
import { profilePhotoReadRateLimit, profilePhotoWriteRateLimit } from "../../plugins/rate-limit.js";
import { errors } from "../../shared/errors.js";
import {
  normalizeProfilePhoto,
  PROFILE_PHOTO_MAX_UPLOAD_BYTES,
  PROFILE_PHOTO_OUTPUT_SIZE,
  ProcessingGate,
} from "./image-processing.js";
import {
  deleteProfilePhoto,
  readProfilePhoto,
  saveProfilePhoto,
  type UploadPrecondition,
} from "./profile-photos.service.js";

export interface ProfilePhotosRoutesOptions {
  appConfig: Config;
  /** Sobrescreve PROFILE_PHOTOS_ENABLED (testes). */
  enabled?: boolean;
  /** Limite de processamentos simultâneos (testes). */
  gate?: ProcessingGate;
}

/** Tipos aceitos no corpo. O conteúdo é conferido pelos bytes, não por isto. */
const UPLOAD_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp", "application/octet-stream"];

const uuid = z.string().uuid();
/** Versão = token base64url de 16..64 caracteres (ver `newPhotoVersion`). */
const VERSION_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** `"abc"` → `abc`. Só ETag forte e único; qualquer outra forma é inválida. */
export function parseEtag(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const match = /^\s*"([A-Za-z0-9_-]{16,64})"\s*$/.exec(header);
  return match?.[1] ?? null;
}

function uploadPrecondition(request: FastifyRequest): UploadPrecondition {
  const ifNoneMatch = request.headers["if-none-match"];
  const ifMatch = request.headers["if-match"];
  if (ifMatch !== undefined) {
    const version = parseEtag(ifMatch);
    if (!version || !VERSION_PATTERN.test(version)) throw errors.profilePhotoConflict();
    return { kind: "match", version };
  }
  if (typeof ifNoneMatch === "string" && ifNoneMatch.trim() === "*") return { kind: "absent" };
  throw errors.profilePhotoPreconditionRequired();
}

/**
 * Foto de perfil (ADR 0022):
 *
 * - `GET    /me/profile-photo/capabilities` — o app decide se oferece o recurso;
 * - `PUT    /me/profile-photo` — envia/substitui (corpo = bytes da imagem,
 *   pré-condição obrigatória);
 * - `DELETE /me/profile-photo` — remove (sempre permitido, mesmo desligado);
 * - `GET    /me/profile-photo` e `GET /users/:userId/profile-photo` — a imagem
 *   normalizada, com ETag. Sem URL pública: tudo exige Bearer.
 *
 * Recurso desligado → 404 PROFILE_PHOTOS_UNAVAILABLE em enviar e ler; o app
 * mostra as iniciais. Nenhuma rota de SOS, trajeto ou localização depende
 * daqui.
 */
export async function profilePhotosRoutes(
  app: FastifyInstance,
  options: ProfilePhotosRoutesOptions,
): Promise<void> {
  const enabled = options.enabled ?? options.appConfig.profilePhotos.enabled;
  const gate = options.gate ?? new ProcessingGate();
  const profile = options.appConfig.rateLimitProfile;

  // `onRequest` (e não `preHandler`): sem Bearer válido, o corpo de até 5 MiB
  // nem chega a ser lido.
  app.addHook("onRequest", app.authenticate);

  // Encapsulado neste plugin: o resto da API continua aceitando só JSON.
  app.addContentTypeParser(
    UPLOAD_CONTENT_TYPES,
    { parseAs: "buffer", bodyLimit: PROFILE_PHOTO_MAX_UPLOAD_BYTES },
    (_request, body, done) => done(null, body),
  );

  const requireEnabled = () => {
    if (!enabled) throw errors.profilePhotosUnavailable();
  };

  const requestIdOf = (request: FastifyRequest) =>
    typeof request.id === "string" ? request.id : null;

  async function sendPhoto(
    request: FastifyRequest,
    reply: FastifyReply,
    viewerUserId: string,
    targetUserId: string,
  ) {
    const photo = await readProfilePhoto(app.db, viewerUserId, targetUserId);
    const etag = `"${photo.version}"`;
    // Sem cache compartilhado ou em disco: o app guarda só em memória.
    reply
      .header("cache-control", "private, no-store")
      .header("etag", etag)
      .header("vary", "Authorization");
    if (parseEtag(request.headers["if-none-match"]) === photo.version) {
      return reply.status(304).send();
    }
    return reply.type(photo.mediaType).send(photo.content);
  }

  app.get("/me/profile-photo/capabilities", async () => ({
    enabled,
    maxUploadBytes: PROFILE_PHOTO_MAX_UPLOAD_BYTES,
    outputSize: PROFILE_PHOTO_OUTPUT_SIZE,
    acceptedTypes: ["image/jpeg", "image/png", "image/webp"],
  }));

  app.get(
    "/me/profile-photo",
    { config: { rateLimit: profilePhotoReadRateLimit(profile) } },
    async (request, reply) => {
      requireEnabled();
      return sendPhoto(request, reply, request.auth.userId, request.auth.userId);
    },
  );

  app.get(
    "/users/:userId/profile-photo",
    { config: { rateLimit: profilePhotoReadRateLimit(profile) } },
    async (request, reply) => {
      requireEnabled();
      // ID malformado → o mesmo 404 de "sem acesso" (nunca erro de SQL).
      const parsed = uuid.safeParse((request.params as { userId?: unknown }).userId);
      if (!parsed.success) throw errors.profilePhotoNotFound();
      return sendPhoto(request, reply, request.auth.userId, parsed.data);
    },
  );

  app.put(
    "/me/profile-photo",
    {
      bodyLimit: PROFILE_PHOTO_MAX_UPLOAD_BYTES,
      config: { rateLimit: profilePhotoWriteRateLimit(profile) },
      // Recurso desligado e pré-condição ausente/malformada são recusados
      // ANTES de ler o corpo.
      onRequest: async (request) => {
        requireEnabled();
        uploadPrecondition(request);
      },
    },
    async (request, reply) => {
      const precondition = uploadPrecondition(request);
      const body = request.body;
      if (!Buffer.isBuffer(body)) throw errors.profilePhotoUnsupported();

      const photo = await gate.run(() => normalizeProfilePhoto(body));
      const saved = await saveProfilePhoto(app.db, request.auth.userId, photo, precondition, {
        requestId: requestIdOf(request),
      });
      request.log.info({ event: "profile_photo_updated" }, "Foto de perfil atualizada");
      return reply
        .header("etag", `"${saved.version}"`)
        .header("cache-control", "no-store")
        .send({ profilePhoto: saved });
    },
  );

  app.delete(
    "/me/profile-photo",
    { config: { rateLimit: profilePhotoWriteRateLimit(profile) } },
    async (request, reply) => {
      const ifMatchHeader = request.headers["if-match"];
      let ifMatch: string | null = null;
      if (ifMatchHeader !== undefined) {
        ifMatch = parseEtag(ifMatchHeader);
        if (!ifMatch) throw errors.profilePhotoConflict();
      }
      const { removed } = await deleteProfilePhoto(app.db, request.auth.userId, ifMatch, {
        requestId: requestIdOf(request),
      });
      if (removed) {
        request.log.info({ event: "profile_photo_deleted" }, "Foto de perfil removida");
      }
      return reply.status(204).send();
    },
  );
}
