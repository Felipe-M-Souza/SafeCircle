import { and, countDistinct, eq, inArray, ne, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../../infrastructure/database/client.js";
import {
  alertNotificationStatuses,
  groupMemberships,
  pushDeliveries,
  pushDevices,
  type AlertNotificationStatus,
} from "../../infrastructure/database/schema.js";
import { createRealtimeEvent } from "../../infrastructure/realtime/events.js";
import type { RealtimePublisher } from "../../infrastructure/realtime/realtime-publisher.js";
import { sosNotificationStatusTotal } from "../../observability/metrics.js";

/**
 * Encaminhamento das notificações de um SOS (issue #82, ADR 0024).
 *
 * "SOS criado" e "notificações encaminhadas" são coisas diferentes: o alerta
 * nasce com ou sem destinatários, e este estado é calculado na ENTREGA. Nunca
 * afirma que alguém viu — `FORWARDED` só quer dizer que o serviço de push
 * aceitou para ao menos um aparelho.
 *
 * Tudo aqui é melhor esforço do ponto de vista do SOS: uma falha ao gravar o
 * estado nunca desfaz nem atrasa o alerta.
 */

type Db = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Registra o estado inicial (`PENDING`) na transação do alerta, dentro de um
 * SAVEPOINT: se a gravação falhar, só ela é desfeita e o SOS segue.
 */
export async function recordPendingNotificationStatus(tx: Db, alertId: string): Promise<boolean> {
  try {
    await tx.transaction(async (savepoint) => {
      await savepoint
        .insert(alertNotificationStatuses)
        .values({ alertId, status: "PENDING" })
        .onConflictDoNothing();
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Pessoas (não aparelhos) do grupo, fora quem pediu ajuda, com ao menos um
 * aparelho ativo. Quatro aparelhos de uma pessoa valem um destinatário.
 */
export async function countEligibleMembers(
  db: Db,
  groupId: string,
  excludeUserId: string,
): Promise<number> {
  const [row] = await db
    .select({ count: countDistinct(pushDevices.userId) })
    .from(pushDevices)
    .innerJoin(
      groupMemberships,
      and(eq(groupMemberships.groupId, groupId), eq(groupMemberships.userId, pushDevices.userId)),
    )
    .where(and(eq(pushDevices.isActive, true), ne(pushDevices.userId, excludeUserId)));
  return Number(row?.count ?? 0);
}

export interface NotificationStatusChange {
  alertId: string;
  /** Quem criou o alerta: o único que recebe o estado. */
  creatorUserId: string;
  status: Exclude<AlertNotificationStatus, "PENDING">;
  eligibleMembers: number;
}

/**
 * Grava o desfecho sem nunca regredir: `FORWARDED` é definitivo (uma repetição
 * depois de um reinício do processo não volta a "ninguém pode receber"), e o
 * mesmo estado não é regravado. `NO_ELIGIBLE_RECIPIENTS` e `FAILED` podem virar
 * `FORWARDED` se uma tentativa posterior for aceita.
 *
 * Devolve `true` só quando o estado mudou; aí conta a métrica e avisa quem
 * pediu ajuda pelo realtime (só o ID do alerta: a tela busca o estado no REST).
 */
export async function setNotificationStatus(
  deps: { db: Db; realtime: RealtimePublisher; log: FastifyBaseLogger },
  change: NotificationStatusChange,
  logContext: Record<string, unknown> = {},
): Promise<boolean> {
  const rows = await deps.db
    .insert(alertNotificationStatuses)
    .values({
      alertId: change.alertId,
      status: change.status,
      eligibleMembers: change.eligibleMembers,
    })
    .onConflictDoUpdate({
      target: alertNotificationStatuses.alertId,
      set: {
        status: change.status,
        eligibleMembers: change.eligibleMembers,
        updatedAt: sql`now()`,
      },
      setWhere: sql`${alertNotificationStatuses.status} <> 'FORWARDED' and ${alertNotificationStatuses.status} <> ${change.status}`,
    })
    .returning({ alertId: alertNotificationStatuses.alertId });
  if (rows.length === 0) return false;

  sosNotificationStatusTotal.inc({ status: change.status });
  if (change.status === "NO_ELIGIBLE_RECIPIENTS") {
    // Sem IDs de pessoa, token, e-mail ou localização: só o alerta e o evento.
    deps.log.warn(
      { event: "sos_no_eligible_recipients", alertId: change.alertId, ...logContext },
      "SOS sem nenhum destinatário apto a receber push",
    );
  } else if (change.status === "FAILED") {
    deps.log.warn(
      { event: "sos_notification_failed", alertId: change.alertId, ...logContext },
      "SOS: tentativas de notificar o grupo esgotadas",
    );
  }
  try {
    deps.realtime.publishToUser(
      change.creatorUserId,
      createRealtimeEvent("ALERT_NOTIFICATION_STATUS_CHANGED", { alertId: change.alertId }),
    );
  } catch {
    // Realtime é acelerador: a tela também recarrega ao voltar ao primeiro plano.
  }
  return true;
}

/**
 * O serviço de push já aceitou este evento para algum aparelho (ADR 0023)?
 * O aceite persistido é a fonte da verdade do FORWARDED: cobre a recuperação
 * depois de uma queda entre gravar o aceite e gravar o estado — por evento
 * expirado ou por nova tentativa que já não acha destinatários.
 */
export async function hasPersistedAcceptance(db: Db, outboxEventId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: pushDeliveries.id })
    .from(pushDeliveries)
    .where(eq(pushDeliveries.outboxEventId, outboxEventId))
    .limit(1);
  return row !== undefined;
}

/**
 * Estado de cada alerta informado; alertas anteriores ao recurso ficam de fora.
 *
 * Tolerante a falha: a leitura vai junto de toda resposta de alerta (inclusive a
 * do próprio SOS recém-criado), e um problema aqui não pode transformar um SOS
 * gravado em erro para o app. Roda num SAVEPOINT quando chamada dentro de uma
 * transação, para não abortá-la; falhou → "sem informação".
 */
export async function loadNotificationStatuses(
  db: Db,
  alertIds: string[],
): Promise<Map<string, AlertNotificationStatus>> {
  if (alertIds.length === 0) return new Map();
  try {
    const rows = await db.transaction((savepoint) =>
      savepoint
        .select({
          alertId: alertNotificationStatuses.alertId,
          status: alertNotificationStatuses.status,
        })
        .from(alertNotificationStatuses)
        .where(inArray(alertNotificationStatuses.alertId, alertIds)),
    );
    return new Map(rows.map((row) => [row.alertId, row.status]));
  } catch {
    return new Map();
  }
}
