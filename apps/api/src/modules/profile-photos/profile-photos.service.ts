import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../../infrastructure/database/client.js";
import {
  groupMemberships,
  userProfilePhotos,
  users,
} from "../../infrastructure/database/schema.js";
import { enqueueProfilePhotoAuditEffect } from "../../outbox/effects.js";
import type { Transaction } from "../../outbox/outbox.service.js";
import { errors } from "../../shared/errors.js";
import type { NormalizedPhoto } from "./image-processing.js";

/**
 * Foto de perfil (ADR 0022) — regras de leitura e escrita.
 *
 * **Leitura de terceiros**: só quem está AGORA num grupo de confiança em comum
 * com a pessoa. Convite pendente não é membership; quem saiu do grupo perde o
 * acesso na próxima leitura (a regra é reavaliada a cada pedido, sem cache no
 * servidor). Pessoa inexistente, sem grupo em comum e sem foto recebem a MESMA
 * resposta (404 PROFILE_PHOTO_NOT_FOUND): o endpoint não serve para descobrir
 * contas nem quem está em qual grupo. A foto não concede nada além dela mesma
 * — localização, bateria, trajetos e SOS seguem as próprias regras.
 *
 * **Escrita**: só a própria pessoa (o `userId` vem do token, nunca da URL).
 * Concorrência por pré-condição: o upload informa a versão que está
 * substituindo (`If-Match`) ou que não havia foto (`If-None-Match: *`). Com a
 * linha do usuário travada (`FOR UPDATE`, a mesma trava da exclusão de conta),
 * uma operação obsoleta — upload antigo chegando depois de uma remoção ou de
 * outro upload — recebe 412 e NUNCA recria nem sobrescreve a foto atual.
 */

type Db = Database | Transaction;

export interface ProfilePhotoSummary {
  version: string;
  updatedAt: string;
}

export interface StoredProfilePhoto {
  content: Buffer;
  mediaType: string;
  version: string;
  updatedAt: Date;
}

/** Pré-condição do upload: substituir uma versão conhecida, ou criar a primeira. */
export type UploadPrecondition = { kind: "match"; version: string } | { kind: "absent" };

/** Token opaco e aleatório (22 caracteres base64url): não revela horário nem conteúdo. */
export function newPhotoVersion(): string {
  return randomBytes(16).toString("base64url");
}

/** Versão e data da foto da pessoa, ou `null` (para /me e listas de membros). */
export async function getProfilePhotoSummary(
  db: Db,
  userId: string,
): Promise<ProfilePhotoSummary | null> {
  const [row] = await db
    .select({ version: userProfilePhotos.version, updatedAt: userProfilePhotos.updatedAt })
    .from(userProfilePhotos)
    .where(eq(userProfilePhotos.userId, userId))
    .limit(1);
  return row ? { version: row.version, updatedAt: row.updatedAt.toISOString() } : null;
}

/**
 * Foto de `targetUserId` vista por `viewerUserId`. Uma única consulta decide
 * autorização e existência, para que "não pode ver" e "não existe" sejam
 * indistinguíveis (inclusive no tempo de resposta, dentro do razoável).
 */
export async function readProfilePhoto(
  db: Database,
  viewerUserId: string,
  targetUserId: string,
): Promise<StoredProfilePhoto> {
  const viewer = alias(groupMemberships, "viewer_membership");
  const target = alias(groupMemberships, "target_membership");
  const sharesGroup = db
    .select({ one: sql`1` })
    .from(viewer)
    .innerJoin(target, eq(target.groupId, viewer.groupId))
    .where(and(eq(viewer.userId, viewerUserId), eq(target.userId, targetUserId)));

  const [row] = await db
    .select({
      content: userProfilePhotos.content,
      mediaType: userProfilePhotos.mediaType,
      version: userProfilePhotos.version,
      updatedAt: userProfilePhotos.updatedAt,
    })
    .from(userProfilePhotos)
    .where(
      and(
        eq(userProfilePhotos.userId, targetUserId),
        viewerUserId === targetUserId ? sql`true` : sql`exists (${sharesGroup})`,
      ),
    )
    .limit(1);
  if (!row) throw errors.profilePhotoNotFound();
  return row;
}

async function lockUser(tx: Transaction, userId: string): Promise<void> {
  const [user] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  // Conta excluída enquanto a foto era processada: nada é gravado.
  if (!user) throw errors.unauthorized();
}

async function currentVersion(tx: Transaction, userId: string): Promise<string | null> {
  const [row] = await tx
    .select({ version: userProfilePhotos.version })
    .from(userProfilePhotos)
    .where(eq(userProfilePhotos.userId, userId))
    .limit(1);
  return row?.version ?? null;
}

export interface WriteOptions {
  requestId?: string | null;
  now?: Date;
}

/** Grava (cria ou substitui) a foto JÁ normalizada. */
export async function saveProfilePhoto(
  db: Database,
  userId: string,
  photo: NormalizedPhoto,
  precondition: UploadPrecondition,
  options: WriteOptions = {},
): Promise<ProfilePhotoSummary> {
  const now = options.now ?? new Date();
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const existing = await currentVersion(tx, userId);
    const satisfied =
      precondition.kind === "absent" ? existing === null : existing === precondition.version;
    if (!satisfied) throw errors.profilePhotoConflict();

    const version = newPhotoVersion();
    const values = {
      content: photo.content,
      mediaType: photo.mediaType,
      width: photo.width,
      height: photo.height,
      byteSize: photo.byteSize,
      version,
      updatedAt: now,
    };
    await tx
      .insert(userProfilePhotos)
      .values({ userId, createdAt: now, ...values })
      .onConflictDoUpdate({ target: userProfilePhotos.userId, set: values });

    await enqueueProfilePhotoAuditEffect(tx, {
      action: "UPDATED",
      userId,
      actorUserId: userId,
      requestId: options.requestId ?? null,
    });
    return { version, updatedAt: now.toISOString() };
  });
}

/**
 * Remove a própria foto. Idempotente: sem foto → `removed: false`, sem erro.
 * Com `ifMatch`, só remove aquela versão (uma tela desatualizada não apaga a
 * foto nova enviada de outro aparelho). Vale mesmo com o recurso desligado.
 */
export async function deleteProfilePhoto(
  db: Database,
  userId: string,
  ifMatch: string | null,
  options: WriteOptions = {},
): Promise<{ removed: boolean }> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const existing = await currentVersion(tx, userId);
    if (existing === null) return { removed: false };
    if (ifMatch !== null && ifMatch !== existing) throw errors.profilePhotoConflict();

    await tx.delete(userProfilePhotos).where(eq(userProfilePhotos.userId, userId));
    await enqueueProfilePhotoAuditEffect(tx, {
      action: "DELETED",
      userId,
      actorUserId: userId,
      requestId: options.requestId ?? null,
    });
    return { removed: true };
  });
}

/** Exportação dos próprios dados: a foto em Base64 (só aqui; ver ADR 0022). */
export async function exportProfilePhoto(db: Database, userId: string) {
  const [row] = await db
    .select({
      content: userProfilePhotos.content,
      mediaType: userProfilePhotos.mediaType,
      width: userProfilePhotos.width,
      height: userProfilePhotos.height,
      byteSize: userProfilePhotos.byteSize,
      createdAt: userProfilePhotos.createdAt,
      updatedAt: userProfilePhotos.updatedAt,
    })
    .from(userProfilePhotos)
    .where(eq(userProfilePhotos.userId, userId))
    .limit(1);
  if (!row) return null;
  return {
    mediaType: row.mediaType,
    width: row.width,
    height: row.height,
    byteSize: row.byteSize,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    encoding: "base64" as const,
    data: row.content.toString("base64"),
  };
}
