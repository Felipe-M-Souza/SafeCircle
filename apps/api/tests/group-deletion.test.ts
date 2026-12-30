import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { createAlert } from "./helpers/alerts.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { checkinAction, createCheckin } from "./helpers/checkins.js";
import { addMember, createGroup, setRole } from "./helpers/groups.js";
import { createJourney, journeyAction, postJourney } from "./helpers/journeys.js";
import { postAlert } from "./helpers/alerts.js";
import { dueIn, postCheckin } from "./helpers/checkins.js";
import { drainOutbox } from "./helpers/outbox.js";
import { createCleaner } from "./helpers/test-db.js";
import { confirmationMatches } from "../src/modules/groups/group-deletion.service.js";

/**
 * Exclusão de grupo (missão 05.03): só OWNER, confirmação pelo nome,
 * bloqueada por atividade em andamento, revoga convites e acesso, avisa os
 * membros por realtime, preserva os outros grupos, anti-IDOR e corrida.
 * Dados 100% sintéticos.
 */

let app: FastifyInstance;
const cleaner = createCleaner();

beforeAll(async () => {
  app = await createTestApp({ multiGroupJourneys: { enabled: true } });
});
afterAll(async () => {
  await app.close();
  await cleaner.close();
});
beforeEach(async () => {
  await cleaner.truncate();
});

function del(user: TestUser, groupId: string, confirmName?: string) {
  return app.inject({
    method: "DELETE",
    url: `/groups/${groupId}`,
    headers: authHeaders(user),
    ...(confirmName === undefined ? {} : { payload: { confirmName } }),
  });
}

async function multiJourney(user: TestUser, groupIds: string[]) {
  const res = await postJourney(app, user, { groupIds, durationMinutes: 30 });
  expect(res.statusCode, res.payload).toBe(201);
  return res.json() as { id: string };
}

async function setup() {
  const owner = await registerUser(app, { name: "Dona" });
  const admin = await registerUser(app, { name: "Admin" });
  const member = await registerUser(app, { name: "Membro" });
  const outsider = await registerUser(app, { name: "Fora" });
  const groupId = await createGroup(app, owner, "Família Teste");
  await addMember(app, owner, groupId, admin);
  await addMember(app, owner, groupId, member);
  await setRole(app, owner, groupId, admin, "ADMIN");
  return { owner, admin, member, outsider, groupId };
}

describe("confirmationMatches", () => {
  it("tolera espaços e maiúsculas, nunca outro nome", () => {
    expect(confirmationMatches("Família Teste", "  família   teste ")).toBe(true);
    expect(confirmationMatches("Família Teste", "Familia Teste")).toBe(false);
    expect(confirmationMatches("Família Teste", "Família")).toBe(false);
  });
});

describe("DELETE /groups/:groupId", () => {
  it("permissões: fora 404, MEMBER e ADMIN 403 (sem delegação na v1), sem token 401", async () => {
    const { admin, member, outsider, groupId } = await setup();
    expect((await del(outsider, groupId, "Família Teste")).statusCode).toBe(404);
    expect((await del(member, groupId, "Família Teste")).statusCode).toBe(403);
    const adminRes = await del(admin, groupId, "Família Teste");
    expect(adminRes.statusCode).toBe(403);
    expect(adminRes.json().code).toBe("INSUFFICIENT_GROUP_ROLE");
    const anon = await app.inject({ method: "DELETE", url: `/groups/${groupId}` });
    expect(anon.statusCode).toBe(401);
    // Id malformado: o mesmo 404 (nunca erro de SQL).
    expect((await del(admin, "nao-e-uuid", "x")).statusCode).toBe(404);
    const [row] = await cleaner.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM trusted_groups WHERE id = ${groupId}`;
    expect(row?.count).toBe(1);
  });

  it("exige a confirmação pelo nome (ausente 400, diferente 400) sem apagar nada", async () => {
    const { owner, groupId } = await setup();
    expect((await del(owner, groupId)).statusCode).toBe(400);
    const wrong = await del(owner, groupId, "Outro grupo");
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().code).toBe("GROUP_DELETE_CONFIRMATION_MISMATCH");
    const res = await app.inject({
      method: "GET",
      url: `/groups/${groupId}`,
      headers: authHeaders(owner),
    });
    expect(res.statusCode).toBe(200);
  });

  it("bloqueia com SOS, check-in ou trajeto em andamento (409, só contagens)", async () => {
    const { owner, member, groupId } = await setup();
    const alert = await createAlert(app, member, groupId);
    let res = await del(owner, groupId, "Família Teste");
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("GROUP_DELETION_BLOCKED_BY_ACTIVE_RESOURCES");
    expect(res.json().details).toEqual({ alerts: 1, checkins: 0, journeys: 0 });
    await app.inject({
      method: "POST",
      url: `/alerts/${alert.id}/resolve`,
      headers: authHeaders(member),
    });

    const checkin = await createCheckin(app, member, groupId);
    res = await del(owner, groupId, "Família Teste");
    expect(res.json().details).toEqual({ alerts: 0, checkins: 1, journeys: 0 });
    await checkinAction(app, member, checkin.id, "safe");

    const journey = await createJourney(app, member, groupId);
    res = await del(owner, groupId, "Família Teste");
    expect(res.json().details).toEqual({ alerts: 0, checkins: 0, journeys: 1 });
    await journeyAction(app, member, journey.id, "arrive");

    const preview = await app.inject({
      method: "GET",
      url: `/groups/${groupId}/deletion-preview`,
      headers: authHeaders(owner),
    });
    expect(preview.json()).toMatchObject({ memberCount: 3, canDelete: true });
    expect((await del(owner, groupId, "Família Teste")).statusCode).toBe(204);
  });

  it("trajeto ATIVO de outro grupo que inclui este grupo também bloqueia", async () => {
    const { owner, member, groupId } = await setup();
    const otherGroup = await createGroup(app, member, "Amigos");
    await multiJourney(member, [otherGroup, groupId]);
    const res = await del(owner, groupId, "Família Teste");
    expect(res.statusCode).toBe(409);
    expect(res.json().details.journeys).toBe(1);
  });

  it("exclui: membros perdem acesso, convites deixam de valer, realtime a cada membro, auditoria", async () => {
    const { owner, admin, member, groupId } = await setup();
    const invitee = await registerUser(app, { name: "Convidada" });
    const invitation = await app.inject({
      method: "POST",
      url: `/groups/${groupId}/invitations`,
      headers: authHeaders(owner),
      payload: { email: invitee.email },
    });
    const invitationId = invitation.json().id as string;
    await drainOutbox(app);

    const res = await del(owner, groupId, "família teste");
    expect(res.statusCode).toBe(204);

    for (const user of [owner, admin, member]) {
      const list = await app.inject({ method: "GET", url: "/groups", headers: authHeaders(user) });
      expect(list.json()).toEqual([]);
      const detail = await app.inject({
        method: "GET",
        url: `/groups/${groupId}`,
        headers: authHeaders(user),
      });
      expect(detail.statusCode).toBe(404);
    }
    const accept = await app.inject({
      method: "POST",
      url: `/me/group-invitations/${invitationId}/accept`,
      headers: authHeaders(invitee),
    });
    expect(accept.statusCode).toBe(404);

    const realtime = await cleaner.sql<{ target: string }[]>`
      SELECT payload->>'targetUserId' AS target FROM outbox_events
      WHERE event_type = 'REALTIME_GROUP_MEMBERSHIP_CHANGED' AND aggregate_id = ${groupId}
        AND created_at >= now() - interval '1 minute'
        AND payload->>'targetUserId' IN (${owner.userId}, ${admin.userId}, ${member.userId})`;
    expect(new Set(realtime.map((r) => r.target))).toEqual(
      new Set([owner.userId, admin.userId, member.userId]),
    );

    await drainOutbox(app);
    const audit = await cleaner.sql<
      { actor: string; target: string; group_id: string | null; metadata: Record<string, number> }[]
    >`
      SELECT actor_user_id AS actor, target_id AS target, group_id, metadata FROM audit_events
      WHERE event_type = 'GROUP_DELETED'`;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor: owner.userId,
      target: groupId,
      group_id: null,
      metadata: { memberCount: 3, invitationsRevoked: 1 },
    });
    // Nenhum nome de grupo na trilha.
    expect(JSON.stringify(audit)).not.toContain("Família");
  });

  it("preserva os outros grupos (e um trajeto encerrado compartilhado com eles)", async () => {
    const { owner, member, groupId } = await setup();
    const otherGroup = await createGroup(app, member, "Amigos");
    await addMember(app, member, otherGroup, owner);
    const journey = await multiJourney(member, [groupId, otherGroup]);
    await journeyAction(app, member, journey.id, "arrive");
    const ownAlert = await createAlert(app, member, otherGroup);
    await app.inject({
      method: "POST",
      url: `/alerts/${ownAlert.id}/resolve`,
      headers: authHeaders(member),
    });

    expect((await del(owner, groupId, "Família Teste")).statusCode).toBe(204);

    const other = await app.inject({
      method: "GET",
      url: `/groups/${otherGroup}`,
      headers: authHeaders(owner),
    });
    expect(other.statusCode).toBe(200);
    expect(other.json().memberCount).toBe(2);
    const kept = await app.inject({
      method: "GET",
      url: `/journeys/${journey.id}`,
      headers: authHeaders(owner),
    });
    expect(kept.statusCode).toBe(200);
    expect(kept.json().groupId).toBe(otherGroup);
    const alert = await app.inject({
      method: "GET",
      url: `/alerts/${ownAlert.id}`,
      headers: authHeaders(owner),
    });
    expect(alert.statusCode).toBe(200);
  });

  it("duplicado e concorrente: um 204, o outro 404 — nunca 500", async () => {
    const { owner, groupId } = await setup();
    const [a, b] = await Promise.all([
      del(owner, groupId, "Família Teste"),
      del(owner, groupId, "Família Teste"),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([204, 404]);
    expect((await del(owner, groupId, "Família Teste")).statusCode).toBe(404);
  });

  it("Codex P2: trajeto criado AO MESMO TEMPO que a exclusão — sem deadlock nem 500, resultado coerente", async () => {
    const owner = await registerUser(app, { name: "Dona" });
    const member = await registerUser(app, { name: "Membro" });
    for (let round = 0; round < 8; round += 1) {
      const name = `Corrida ${round}`;
      const groupId = await createGroup(app, owner, name);
      await addMember(app, owner, groupId, member);
      const [journey, deletion] = await Promise.all([
        postJourney(app, member, { groupIds: [groupId], durationMinutes: 30 }),
        del(owner, groupId, name),
      ]);
      expect(journey.statusCode, journey.payload).not.toBe(500);
      expect(deletion.statusCode, deletion.payload).not.toBe(500);
      if (journey.statusCode === 201) {
        // O trajeto venceu: a exclusão o viu e foi bloqueada.
        expect(deletion.statusCode).toBe(409);
        await journeyAction(app, member, (journey.json() as { id: string }).id, "cancel");
        expect((await del(owner, groupId, name)).statusCode).toBe(204);
      } else {
        // A exclusão venceu: o trajeto não foi criado num grupo apagado.
        expect(deletion.statusCode).toBe(204);
        expect(journey.statusCode).toBe(404);
      }
    }
  });

  it("Codex P2: transferir a propriedade AO MESMO TEMPO que excluir — sem deadlock nem 500", async () => {
    const owner = await registerUser(app, { name: "Dona" });
    const heir = await registerUser(app, { name: "Herdeira" });
    // Várias rodadas: os ids das participações saem em ordens diferentes.
    for (let round = 0; round < 10; round += 1) {
      const name = `Transferência ${round}`;
      const groupId = await createGroup(app, owner, name);
      await addMember(app, owner, groupId, heir);
      const [transfer, deletion] = await Promise.all([
        app.inject({
          method: "POST",
          url: `/groups/${groupId}/transfer-ownership`,
          headers: authHeaders(owner),
          payload: { userId: heir.userId },
        }),
        del(owner, groupId, name),
      ]);
      expect(transfer.statusCode, transfer.payload).not.toBe(500);
      expect(deletion.statusCode, deletion.payload).not.toBe(500);
      if (deletion.statusCode === 204) {
        expect(transfer.statusCode).toBe(404);
      } else {
        // A transferência venceu: quem pediu a exclusão já não é dona.
        expect(transfer.statusCode).toBe(204);
        expect(deletion.statusCode).toBe(403);
      }
    }
  });

  it("Codex P2: aceitar convite AO MESMO TEMPO que excluir — sem deadlock nem 500", async () => {
    const owner = await registerUser(app, { name: "Dona" });
    const guest = await registerUser(app, { name: "Convidada" });
    for (let round = 0; round < 10; round += 1) {
      const name = `Convite ${round}`;
      const groupId = await createGroup(app, owner, name);
      const invitation = await app.inject({
        method: "POST",
        url: `/groups/${groupId}/invitations`,
        headers: authHeaders(owner),
        payload: { email: guest.email },
      });
      expect(invitation.statusCode).toBe(201);
      const [accept, deletion] = await Promise.all([
        app.inject({
          method: "POST",
          url: `/me/group-invitations/${invitation.json().id}/accept`,
          headers: authHeaders(guest),
        }),
        del(owner, groupId, name),
      ]);
      expect(accept.statusCode, accept.payload).not.toBe(500);
      expect(deletion.statusCode, deletion.payload).toBe(204);
      // Aceitou antes (e foi removida junto) ou o convite já não existia.
      expect([200, 404, 409]).toContain(accept.statusCode);
      const [left] = await cleaner.sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM group_memberships WHERE group_id = ${groupId}`;
      expect(left?.count).toBe(0);
    }
  });

  it("corrida com convite, SOS e check-in novos: resultado coerente, nunca 500", async () => {
    const owner = await registerUser(app, { name: "Dona" });
    const member = await registerUser(app, { name: "Membro" });
    const stranger = await registerUser(app, { name: "Convidável" });
    const creators = [
      (groupId: string) =>
        app.inject({
          method: "POST",
          url: `/groups/${groupId}/invitations`,
          headers: authHeaders(owner),
          payload: { email: stranger.email },
        }),
      (groupId: string) => postAlert(app, member, { groupId }),
      (groupId: string) => postCheckin(app, member, { groupId, dueAt: dueIn(30) }),
    ];
    for (let round = 0; round < 12; round += 1) {
      const name = `Criação ${round}`;
      const groupId = await createGroup(app, owner, name);
      await addMember(app, owner, groupId, member);
      const create = creators[round % creators.length]!;
      const [created, deletion] = await Promise.all([create(groupId), del(owner, groupId, name)]);
      expect(created.statusCode, created.payload).not.toBe(500);
      expect(deletion.statusCode, deletion.payload).not.toBe(500);
      if (deletion.statusCode === 204) {
        // Convite pode ter entrado antes e ido junto; SOS/check-in, não (bloqueariam).
        expect(round % creators.length === 0 ? [201, 404] : [404]).toContain(created.statusCode);
      } else {
        expect(deletion.statusCode).toBe(409);
        expect(created.statusCode).toBe(201);
      }
    }
  });

  it("deletion-preview: só OWNER (ADMIN 403, fora 404)", async () => {
    const { owner, admin, outsider, groupId } = await setup();
    const url = `/groups/${groupId}/deletion-preview`;
    const asOwner = await app.inject({ method: "GET", url, headers: authHeaders(owner) });
    expect(asOwner.json()).toEqual({
      name: "Família Teste",
      memberCount: 3,
      pendingInvitations: 0,
      active: { alerts: 0, checkins: 0, journeys: 0 },
      canDelete: true,
    });
    expect((await app.inject({ method: "GET", url, headers: authHeaders(admin) })).statusCode).toBe(
      403,
    );
    expect(
      (await app.inject({ method: "GET", url, headers: authHeaders(outsider) })).statusCode,
    ).toBe(404);
  });
});
