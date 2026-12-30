import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { RateLimitProfile } from "../../config/env.js";
import { profilePhotoReadRateLimit, profilePhotoWriteRateLimit } from "../../plugins/rate-limit.js";
import { errors } from "../../shared/errors.js";
import {
  normalizeProfilePhoto,
  PROFILE_PHOTO_MAX_UPLOAD_BYTES,
  type ProcessingGate,
} from "../profile-photos/image-processing.js";
import { parseEtag, uploadPrecondition } from "../profile-photos/photo-http.js";
import { deleteGroupPhoto, readGroupPhoto, saveGroupPhoto } from "./group-photos.service.js";

const uuid = z.string().uuid();

/**
 * Foto do grupo (missão 05.03), registrada DENTRO do plugin da foto de perfil:
 * mesmo parser de bytes, mesmo limite de processamento simultâneo, mesmos
 * limites de taxa e o MESMO interruptor (`PROFILE_PHOTOS_ENABLED`). Desligado
 * → 404 PROFILE_PHOTOS_UNAVAILABLE e o app mostra o ícone genérico.
 *
 * - `GET    /groups/:groupId/photo` — membros (ETag, `no-store`);
 * - `PUT    /groups/:groupId/photo` — OWNER/ADMIN, pré-condição obrigatória;
 * - `DELETE /groups/:groupId/photo` — OWNER/ADMIN (vale mesmo desligado).
 */
export function registerGroupPhotoRoutes(
  app: FastifyInstance,
  options: { enabled: boolean; gate: ProcessingGate; profile: RateLimitProfile },
): void {
  const { enabled, gate, profile } = options;
  const requireEnabled = () => {
    if (!enabled) throw errors.profilePhotosUnavailable();
  };
  const groupIdOf = (request: FastifyRequest, notFound: () => Error) => {
    const parsed = uuid.safeParse((request.params as { groupId?: unknown }).groupId);
    if (!parsed.success) throw notFound();
    return parsed.data;
  };
  const requestIdOf = (request: FastifyRequest) =>
    typeof request.id === "string" ? request.id : null;

  app.get(
    "/groups/:groupId/photo",
    { config: { rateLimit: profilePhotoReadRateLimit(profile) } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      requireEnabled();
      const groupId = groupIdOf(request, errors.groupPhotoNotFound);
      const photo = await readGroupPhoto(app.db, request.auth.userId, groupId);
      reply
        .header("cache-control", "private, no-store")
        .header("etag", `"${photo.version}"`)
        .header("vary", "Authorization");
      if (parseEtag(request.headers["if-none-match"]) === photo.version) {
        return reply.status(304).send();
      }
      return reply.type(photo.mediaType).send(photo.content);
    },
  );

  app.put(
    "/groups/:groupId/photo",
    {
      bodyLimit: PROFILE_PHOTO_MAX_UPLOAD_BYTES,
      config: { rateLimit: profilePhotoWriteRateLimit(profile) },
      onRequest: async (request) => {
        requireEnabled();
        uploadPrecondition(request);
      },
    },
    async (request, reply) => {
      const groupId = groupIdOf(request, errors.groupNotFound);
      const precondition = uploadPrecondition(request);
      const body = request.body;
      if (!Buffer.isBuffer(body)) throw errors.profilePhotoUnsupported();
      const photo = await gate.run(() => normalizeProfilePhoto(body));
      const saved = await saveGroupPhoto(
        app.db,
        request.auth.userId,
        groupId,
        photo,
        precondition,
        {
          requestId: requestIdOf(request),
        },
      );
      request.log.info({ event: "group_photo_updated" }, "Foto do grupo atualizada");
      return reply
        .header("etag", `"${saved.version}"`)
        .header("cache-control", "no-store")
        .send({ photo: saved });
    },
  );

  app.delete(
    "/groups/:groupId/photo",
    { config: { rateLimit: profilePhotoWriteRateLimit(profile) } },
    async (request, reply) => {
      const groupId = groupIdOf(request, errors.groupNotFound);
      const ifMatchHeader = request.headers["if-match"];
      let ifMatch: string | null = null;
      if (ifMatchHeader !== undefined) {
        ifMatch = parseEtag(ifMatchHeader);
        if (!ifMatch) throw errors.profilePhotoConflict();
      }
      const { removed } = await deleteGroupPhoto(app.db, request.auth.userId, groupId, ifMatch, {
        requestId: requestIdOf(request),
      });
      if (removed) request.log.info({ event: "group_photo_deleted" }, "Foto do grupo removida");
      return reply.status(204).send();
    },
  );
}
