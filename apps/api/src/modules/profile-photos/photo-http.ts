import type { FastifyRequest } from "fastify";
import { errors } from "../../shared/errors.js";
import type { UploadPrecondition } from "./profile-photos.service.js";

/**
 * Pré-condições HTTP das fotos (perfil e grupo): ETag forte, `If-Match` para
 * substituir uma versão conhecida e `If-None-Match: *` para criar a primeira.
 *
 * Versão = token base64url de 16..64 caracteres (ver `newPhotoVersion`). */
export const VERSION_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** `"abc"` → `abc`. Só ETag forte e único; qualquer outra forma é inválida. */
export function parseEtag(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const match = /^\s*"([A-Za-z0-9_-]{16,64})"\s*$/.exec(header);
  return match?.[1] ?? null;
}

export function uploadPrecondition(request: FastifyRequest): UploadPrecondition {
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
