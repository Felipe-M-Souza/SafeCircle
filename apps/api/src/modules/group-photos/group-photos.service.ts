import { eq } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import { trustedGroupPhotos, trustedGroups } from "../../infrastructure/database/schema.js";
import { enqueueAudit, enqueueGroupUpdatedEffect } from "../../outbox/effects.js";
import type { Transaction } from "../../outbox/outbox.service.js";
import { errors } from "../../shared/errors.js";
import { findMembershipRole, requireGroupRole } from "../groups/authorization.js";
import type { NormalizedPhoto } from "../profile-photos/image-processing.js";
import {
  newPhotoVersion,
  type ProfilePhotoSummary,
  type StoredProfilePhoto,
  type UploadPrecondition,
  type WriteOptions,
} from "../profile-photos/profile-photos.service.js";

/**
 * Foto do grupo (missão 05.03) — mesmas regras da foto de perfil (ADR 0022):
 *
 * - leitura: só MEMBROS do grupo (não membro = 404, indistinguível de "sem
 *   foto"); nunca URL pública;
 * - escrita: OWNER ou ADMIN (MEMBER = 403), com pré-condição de versão — duas
 *   telas não se sobrescrevem às cegas;
 * - a imagem já chega normalizada (`normalizeProfilePhoto`): recortada,
 *   reduzida, JPEG novo, SEM EXIF/GPS/XMP/ICC.
 */
export async function readGroupPhoto(
  db: Database,
  viewerUserId: string,
  groupId: string,
): Promise<StoredProfilePhoto> {
  const role = await findMembershipRole(db, groupId, viewerUserId);
  if (!role) throw errors.groupPhotoNotFound();
  const [row] = await db
    .select({
      content: trustedGroupPhotos.content,
      mediaType: trustedGroupPhotos.mediaType,
      version: trustedGroupPhotos.version,
      updatedAt: trustedGroupPhotos.updatedAt,
    })
    .from(trustedGroupPhotos)
    .where(eq(trustedGroupPhotos.groupId, groupId))
    .limit(1);
  if (!row) throw errors.groupPhotoNotFound();
  return row;
}

/**
 * Trava o grupo (`FOR NO KEY UPDATE`): exclusão concorrente do grupo espera e
 * não deixa foto órfã; um SOS criado ao mesmo tempo NÃO espera (o lock não
 * conflita com a checagem de FK).
 */
async function lockGroup(tx: Transaction, groupId: string): Promise<void> {
  const [group] = await tx
    .select({ id: trustedGroups.id })
    .from(trustedGroups)
    .where(eq(trustedGroups.id, groupId))
    .for("no key update");
  if (!group) throw errors.groupNotFound();
}

async function currentVersion(tx: Transaction, groupId: string): Promise<string | null> {
  const [row] = await tx
    .select({ version: trustedGroupPhotos.version })
    .from(trustedGroupPhotos)
    .where(eq(trustedGroupPhotos.groupId, groupId))
    .limit(1);
  return row?.version ?? null;
}

async function audit(
  tx: Transaction,
  action: "UPDATED" | "DELETED",
  groupId: string,
  actorUserId: string,
  requestId: string | null,
) {
  await enqueueAudit(tx, `AUDIT_GROUP_PHOTO_${action}`, {
    aggregateType: "GROUP",
    aggregateId: groupId,
    groupId,
    actorUserId,
    targetType: "GROUP",
    targetId: groupId,
    requestId,
  });
  // Membros com a tela aberta recarregam e veem a foto nova (ou o ícone).
  await enqueueGroupUpdatedEffect(tx, { groupId, requestId });
}

/** Grava (cria ou substitui) a foto JÁ normalizada. OWNER/ADMIN. */
export async function saveGroupPhoto(
  db: Database,
  actorUserId: string,
  groupId: string,
  photo: NormalizedPhoto,
  precondition: UploadPrecondition,
  options: WriteOptions = {},
): Promise<ProfilePhotoSummary> {
  const now = options.now ?? new Date();
  return db.transaction(async (tx) => {
    await lockGroup(tx, groupId);
    await requireGroupRole(tx, groupId, actorUserId, ["OWNER", "ADMIN"]);
    const existing = await currentVersion(tx, groupId);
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
      updatedByUserId: actorUserId,
      updatedAt: now,
    };
    await tx
      .insert(trustedGroupPhotos)
      .values({ groupId, createdAt: now, ...values })
      .onConflictDoUpdate({ target: trustedGroupPhotos.groupId, set: values });
    await audit(tx, "UPDATED", groupId, actorUserId, options.requestId ?? null);
    return { version, updatedAt: now.toISOString() };
  });
}

/** Remove a foto. Idempotente; com `ifMatch`, só aquela versão. OWNER/ADMIN. */
export async function deleteGroupPhoto(
  db: Database,
  actorUserId: string,
  groupId: string,
  ifMatch: string | null,
  options: WriteOptions = {},
): Promise<{ removed: boolean }> {
  return db.transaction(async (tx) => {
    await lockGroup(tx, groupId);
    await requireGroupRole(tx, groupId, actorUserId, ["OWNER", "ADMIN"]);
    const existing = await currentVersion(tx, groupId);
    if (existing === null) return { removed: false };
    if (ifMatch !== null && ifMatch !== existing) throw errors.profilePhotoConflict();
    await tx.delete(trustedGroupPhotos).where(eq(trustedGroupPhotos.groupId, groupId));
    await audit(tx, "DELETED", groupId, actorUserId, options.requestId ?? null);
    return { removed: true };
  });
}
