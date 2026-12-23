import { and, desc, eq } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  alertAcknowledgements,
  users,
  type AcknowledgementType,
} from "../../infrastructure/database/schema.js";
import { enqueueRealtime, type DomainActionOptions } from "../../outbox/effects.js";
import { errors } from "../../shared/errors.js";
import { loadAccessibleAlert } from "./alert-access.js";
import { stopPendingEscalation } from "./escalation.service.js";

/**
 * Acknowledgements (Phase 5): estado declarado por um membro sobre um alerta.
 *
 * Política (ADR 0006):
 * - somente membros atuais do grupo (externo → ALERT_NOT_FOUND, anti-IDOR);
 * - o criador não registra acknowledgement (FORBIDDEN);
 * - só alertas ACTIVE aceitam alteração (ALERT_NOT_ACTIVE); leitura é livre
 *   para membros mesmo após o encerramento;
 * - um estado atual por (alerta, usuário) — upsert; qualquer estado explícito
 *   pode substituir outro, exceto que `SEEN` nunca rebaixa um estado existente
 *   (é o "auto-SEEN" ao abrir a tela);
 * - a autoria vem sempre de `request.auth.userId`, nunca do body.
 *
 * Confirmação humana (ADR 0019): ACKNOWLEDGED, GOING_TO_HELP e
 * EMERGENCY_SERVICES_CONTACTED sempre são; `SEEN` só é quando o app marca
 * `explicit: true` (botão VI O ALERTA). O "visto" automático ao abrir a tela
 * — e o VI de apps antigos, que não mandam o campo — NÃO confirma: na dúvida,
 * mais reforços, nunca menos. A confirmação grava `confirmed_at` e interrompe
 * o escalonamento na mesma transação.
 */
export function isHumanConfirmation(type: AcknowledgementType, explicit: boolean): boolean {
  return type !== "SEEN" || explicit;
}

export interface AcknowledgementView {
  user: { id: string; name: string };
  type: AcknowledgementType;
  updatedAt: string;
  /** Quando houve confirmação humana explícita; `null` para o visto automático. */
  confirmedAt: string | null;
}

function isUniqueViolation(error: unknown): boolean {
  const code = (value: unknown): unknown =>
    typeof value === "object" && value !== null && "code" in value
      ? (value as { code?: unknown }).code
      : undefined;
  return code(error) === "23505" || code((error as { cause?: unknown } | null)?.cause) === "23505";
}

async function loadView(
  db: Database,
  alertId: string,
  userId: string,
): Promise<AcknowledgementView> {
  const [row] = await db
    .select({
      userId: users.id,
      userName: users.name,
      type: alertAcknowledgements.type,
      updatedAt: alertAcknowledgements.updatedAt,
      confirmedAt: alertAcknowledgements.confirmedAt,
    })
    .from(alertAcknowledgements)
    .innerJoin(users, eq(users.id, alertAcknowledgements.userId))
    .where(
      and(eq(alertAcknowledgements.alertId, alertId), eq(alertAcknowledgements.userId, userId)),
    )
    .limit(1);
  if (!row) {
    throw new Error("Acknowledgement não encontrado após gravação.");
  }
  return {
    user: { id: row.userId, name: row.userName },
    type: row.type,
    updatedAt: row.updatedAt.toISOString(),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
  };
}

export async function listAcknowledgements(
  db: Database,
  userId: string,
  alertId: string,
): Promise<AcknowledgementView[]> {
  await loadAccessibleAlert(db, userId, alertId);
  const rows = await db
    .select({
      userId: users.id,
      userName: users.name,
      type: alertAcknowledgements.type,
      updatedAt: alertAcknowledgements.updatedAt,
      confirmedAt: alertAcknowledgements.confirmedAt,
    })
    .from(alertAcknowledgements)
    .innerJoin(users, eq(users.id, alertAcknowledgements.userId))
    .where(eq(alertAcknowledgements.alertId, alertId))
    .orderBy(desc(alertAcknowledgements.updatedAt));
  return rows.map((row) => ({
    user: { id: row.userId, name: row.userName },
    type: row.type,
    updatedAt: row.updatedAt.toISOString(),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
  }));
}

export interface SetAcknowledgementResult {
  acknowledgement: AcknowledgementView;
  /** Verdadeiro quando o estado persistido mudou (publica evento realtime). */
  changed: boolean;
  groupId: string;
}

export async function setAcknowledgement(
  db: Database,
  userId: string,
  alertId: string,
  type: AcknowledgementType,
  options: DomainActionOptions & { explicit?: boolean } = {},
): Promise<SetAcknowledgementResult> {
  const alert = await loadAccessibleAlert(db, userId, alertId);
  if (alert.createdByUserId === userId) {
    throw errors.forbidden();
  }
  if (alert.status !== "ACTIVE") {
    throw errors.alertNotActive();
  }

  for (let attempt = 0; ; attempt += 1) {
    try {
      const changed = await upsert(
        db,
        userId,
        alertId,
        type,
        isHumanConfirmation(type, options.explicit === true),
        alert.groupId,
        options,
      );
      return {
        acknowledgement: await loadView(db, alertId, userId),
        changed,
        groupId: alert.groupId,
      };
    } catch (error) {
      // Dois inserts concorrentes: o segundo repete e encontra a linha existente.
      if (attempt === 0 && isUniqueViolation(error)) {
        continue;
      }
      throw error;
    }
  }
}

async function upsert(
  db: Database,
  userId: string,
  alertId: string,
  type: AcknowledgementType,
  human: boolean,
  groupId: string,
  options: DomainActionOptions,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: alertAcknowledgements.id,
        type: alertAcknowledgements.type,
        confirmedAt: alertAcknowledgements.confirmedAt,
      })
      .from(alertAcknowledgements)
      .where(
        and(eq(alertAcknowledgements.alertId, alertId), eq(alertAcknowledgements.userId, userId)),
      )
      .limit(1)
      .for("update");

    // Phase 10: mudança e evento realtime no MESMO COMMIT.
    const enqueue = () =>
      enqueueRealtime(tx, "REALTIME_ALERT_ACKNOWLEDGEMENT_CHANGED", {
        aggregateType: "ALERT",
        aggregateId: alertId,
        groupId,
        requestId: options.requestId ?? null,
        payload: { alertId, groupId, userId },
      });

    // ADR 0019: confirmação humana interrompe os reforços na MESMA transação.
    const stopEscalation = () =>
      stopPendingEscalation(tx, {
        alertId,
        groupId,
        reason: "STOPPED_ACKNOWLEDGED",
        actorUserId: userId,
        requestId: options.requestId ?? null,
      });
    const now = new Date();

    if (!existing) {
      await tx
        .insert(alertAcknowledgements)
        .values({ alertId, userId, type, confirmedAt: human ? now : null });
      await enqueue();
      if (human) await stopEscalation();
      return true;
    }
    // Só preenche confirmed_at na primeira confirmação humana; nunca apaga.
    const confirmNow = human && existing.confirmedAt === null;
    // SEEN nunca rebaixa um estado já declarado.
    const keepType = type === "SEEN" && existing.type !== "SEEN";
    if ((keepType || existing.type === type) && !confirmNow) {
      return false;
    }
    await tx
      .update(alertAcknowledgements)
      .set({
        ...(keepType ? {} : { type }),
        ...(confirmNow ? { confirmedAt: now } : {}),
        updatedAt: now,
      })
      .where(eq(alertAcknowledgements.id, existing.id));
    await enqueue();
    if (human) await stopEscalation();
    return true;
  });
}
