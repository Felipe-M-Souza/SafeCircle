import { eq, inArray, lt } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import { pushDeliveries, pushDevices } from "../../infrastructure/database/schema.js";
import {
  fingerprintToken,
  type PushDeliveryResult,
} from "../../infrastructure/push/push-provider.js";

/**
 * Registro das mensagens aceitas pela Expo (ADR 0023).
 *
 * Só guarda ids, a impressão digital truncada do token e códigos curtos —
 * nunca o token, o conteúdo da notificação ou quem a recebeu.
 */

/** Primeira consulta: o recibo costuma sair em segundos. */
export const FIRST_RECEIPT_CHECK_MS = 30_000;
export const PUSH_DELIVERY_RETENTION_DAYS = 30;

/** Impressões digitais de quem já teve a mensagem deste evento aceita. */
export async function loadDeliveredFingerprints(
  db: Database,
  outboxEventId: string,
): Promise<Set<string>> {
  const rows = await db
    .select({ fingerprint: pushDeliveries.tokenFingerprint })
    .from(pushDeliveries)
    .where(eq(pushDeliveries.outboxEventId, outboxEventId));
  return new Set(rows.map((row) => row.fingerprint));
}

export async function recordAcceptedDeliveries(
  db: Database,
  outboxEventId: string,
  messageType: string,
  results: PushDeliveryResult[],
  now: Date = new Date(),
): Promise<void> {
  const accepted = results.filter((result) => result.status === "sent");
  if (accepted.length === 0) return;

  const devices = await db
    .select({ id: pushDevices.id, token: pushDevices.token })
    .from(pushDevices)
    .where(
      inArray(
        pushDevices.token,
        accepted.map((result) => result.to),
      ),
    );
  const deviceByToken = new Map(devices.map((device) => [device.token, device.id]));

  const rows = accepted.flatMap((result) => {
    // Aparelho removido ou token trocado durante o envio: nada a acompanhar.
    const pushDeviceId = deviceByToken.get(result.to);
    if (!pushDeviceId) return [];
    return [
      {
        outboxEventId,
        pushDeviceId,
        tokenFingerprint: fingerprintToken(result.to),
        messageType,
        ticketId: result.ticketId ?? null,
        acceptedAt: now,
        nextCheckAt: result.ticketId ? new Date(now.getTime() + FIRST_RECEIPT_CHECK_MS) : null,
      },
    ];
  });
  if (rows.length > 0) await db.insert(pushDeliveries).values(rows).onConflictDoNothing();
}

export async function deleteExpiredPushDeliveries(
  db: Database,
  now: Date = new Date(),
  days: number = PUSH_DELIVERY_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(pushDeliveries)
    .where(lt(pushDeliveries.acceptedAt, cutoff))
    .returning({ id: pushDeliveries.id });
  return deleted.length;
}
