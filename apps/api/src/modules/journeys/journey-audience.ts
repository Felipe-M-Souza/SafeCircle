import { and, asc, eq, ne } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  groupMemberships,
  pushDevices,
  safeJourneyGroups,
  safeJourneys,
} from "../../infrastructure/database/schema.js";
import { journeyOwnerInGroup } from "./journey-access.js";

/**
 * Destinatários de um evento de trajeto (multigrupos — ADR 0021), calculados
 * NO MOMENTO DA ENTREGA, nunca no enfileiramento: quem saiu de um grupo, ou
 * cujo grupo foi removido do trajeto, entre o commit e o envio não recebe.
 *
 * Cada pessoa recebe UMA vez, mesmo estando em vários grupos do trajeto, com o
 * `groupId` de um grupo DELA (o mais antigo no compartilhamento): o payload
 * nunca revela a existência de outro grupo. O dono recebe o grupo principal.
 *
 * Só contam os grupos de que o DONO ainda é membro ({@link journeyOwnerInGroup}):
 * um evento pendente (ou um retry) de um trajeto cuja dona saiu do grupo não
 * chega a esse grupo.
 */
export interface JourneyAudience {
  ownerUserId: string;
  primaryGroupId: string;
  /** userId → groupId visível para essa pessoa (inclui o dono). */
  recipients: Map<string, string>;
}

export async function loadJourneyAudience(
  db: Database,
  journeyId: string,
): Promise<JourneyAudience | null> {
  const [journey] = await db
    .select({ userId: safeJourneys.userId, groupId: safeJourneys.groupId })
    .from(safeJourneys)
    .where(eq(safeJourneys.id, journeyId))
    .limit(1);
  if (!journey) return null;
  const rows = await db
    .select({ userId: groupMemberships.userId, groupId: safeJourneyGroups.groupId })
    .from(safeJourneyGroups)
    .innerJoin(groupMemberships, eq(groupMemberships.groupId, safeJourneyGroups.groupId))
    .where(and(eq(safeJourneyGroups.journeyId, journeyId), journeyOwnerInGroup))
    .orderBy(asc(safeJourneyGroups.createdAt), asc(safeJourneyGroups.groupId));
  const recipients = new Map<string, string>();
  for (const row of rows) {
    if (!recipients.has(row.userId)) recipients.set(row.userId, row.groupId);
  }
  recipients.set(journey.userId, journey.groupId);
  return { ownerUserId: journey.userId, primaryGroupId: journey.groupId, recipients };
}

/**
 * Tokens de push ativos dos membros atuais dos grupos do trajeto, exceto
 * `excludeUserId` (o dono). Deduplicados por token: um aparelho presente em
 * vários grupos recebe UMA notificação por evento. Retries legítimos da outbox
 * continuam possíveis (at-least-once), como em qualquer push.
 */
export async function loadJourneyPushRecipients(
  db: Database,
  journeyId: string,
  excludeUserId: string,
): Promise<Array<{ token: string; groupId: string }>> {
  const rows = await db
    .select({ token: pushDevices.token, groupId: safeJourneyGroups.groupId })
    .from(safeJourneyGroups)
    .innerJoin(groupMemberships, eq(groupMemberships.groupId, safeJourneyGroups.groupId))
    .innerJoin(
      pushDevices,
      and(eq(pushDevices.userId, groupMemberships.userId), eq(pushDevices.isActive, true)),
    )
    .where(
      and(
        eq(safeJourneyGroups.journeyId, journeyId),
        ne(groupMemberships.userId, excludeUserId),
        journeyOwnerInGroup,
      ),
    )
    .orderBy(asc(safeJourneyGroups.createdAt), asc(safeJourneyGroups.groupId));
  const byToken = new Map<string, string>();
  for (const row of rows) {
    if (!byToken.has(row.token)) byToken.set(row.token, row.groupId);
  }
  return [...byToken].map(([token, groupId]) => ({ token, groupId }));
}
