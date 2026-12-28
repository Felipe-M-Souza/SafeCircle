import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { drainOutbox } from "./helpers/outbox.js";
import { errorBodyWithoutRequestId } from "./helpers/errors.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { registerActiveDevice } from "./helpers/push.js";
import {
  ageLatestJourneyPoint,
  arriveIn,
  expireJourney,
  getJourney,
  journeyAction,
  postJourney,
  sendJourneyLocation,
  startJourneyLocation,
  syntheticJourneyPoint,
} from "./helpers/journeys.js";
import {
  connectRealtime,
  startRealtimeServer,
  type RealtimeTestClient,
} from "./helpers/realtime.js";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import {
  markOverdueBatch,
  reconcileJourneyGroups,
} from "../src/modules/journeys/journeys.service.js";
import type { RealtimeEvent } from "../src/infrastructure/realtime/events.js";

/**
 * Trajeto Seguro Multigrupos v1 (ADR 0021).
 *
 * Um ÚNICO trajeto (um destino, um prazo, uma sessão de localização, um status
 * do aparelho, um vencimento) compartilhado com um ou mais grupos. Os testes
 * cobrem criação, idempotência, concorrência, isolamento entre grupos,
 * remoção individual, saída/expulsão/exclusão de grupos e a entrega de push e
 * realtime (uma vez por pessoa, com um grupo dela) — além da compatibilidade
 * com o app 0.1.0 (6), que só conhece `groupId`.
 */

const cleaner = createCleaner();
const push = new FakePushProvider();
let app: FastifyInstance;
/** Mesma API com a flag desligada (padrão de produção). */
let flagOffApp: FastifyInstance;
let wsUrl: string;
const openClients: RealtimeTestClient[] = [];

beforeAll(async () => {
  app = await createTestApp({
    pushProvider: push,
    multiGroupJourneys: { enabled: true },
    deviceStatus: { enabled: true },
  });
  flagOffApp = await createTestApp({ multiGroupJourneys: { enabled: false } });
  wsUrl = await startRealtimeServer(app);
});
afterAll(async () => {
  await Promise.all(openClients.map((client) => client.close()));
  await app.close();
  await flagOffApp.close();
  await cleaner.close();
});
beforeEach(async () => {
  await Promise.all(openClients.map((client) => client.close()));
  openClients.length = 0;
  await cleaner.truncate();
  push.reset();
});

/**
 * Ana compartilha trajetos. Bia é dona de "Família" (A), Caio de "Trabalho"
 * (B), Duda de "Amigos" (C). Eva está em A e B. Ana está em A, B e C. Otto é
 * externo, com o próprio grupo.
 */
interface World {
  ana: TestUser;
  bia: TestUser;
  caio: TestUser;
  duda: TestUser;
  eva: TestUser;
  otto: TestUser;
  A: string;
  B: string;
  C: string;
  ottoGroup: string;
}

async function world(): Promise<World> {
  const ana = await registerUser(app, { name: "Ana" });
  const bia = await registerUser(app, { name: "Bia" });
  const caio = await registerUser(app, { name: "Caio" });
  const duda = await registerUser(app, { name: "Duda" });
  const eva = await registerUser(app, { name: "Eva" });
  const otto = await registerUser(app, { name: "Otto" });
  const A = await createGroup(app, bia, "Família");
  const B = await createGroup(app, caio, "Trabalho");
  const C = await createGroup(app, duda, "Amigos");
  const ottoGroup = await createGroup(app, otto, "Outro");
  await addMember(app, bia, A, ana);
  await addMember(app, bia, A, eva);
  await addMember(app, caio, B, ana);
  await addMember(app, caio, B, eva);
  await addMember(app, duda, C, ana);
  await drainOutbox(app);
  push.reset();
  return { ana, bia, caio, duda, eva, otto, A, B, C, ottoGroup };
}

function create(
  user: TestUser,
  groupIds: string[],
  extra: Record<string, unknown> = {},
  key: string = randomUUID(),
  target: FastifyInstance = app,
): Promise<LightMyRequestResponse> {
  return postJourney(target, user, { groupIds, durationMinutes: 30, ...extra }, key);
}

async function created(user: TestUser, groupIds: string[], extra: Record<string, unknown> = {}) {
  const res = await create(user, groupIds, extra);
  expect(res.statusCode, res.payload).toBe(201);
  return res.json() as { id: string; groupId: string; groups: Array<{ id: string }> };
}

function removeGroup(user: TestUser, journeyId: string, groupId: string) {
  return app.inject({
    method: "DELETE",
    url: `/journeys/${journeyId}/groups/${groupId}`,
    headers: authHeaders(user),
  });
}

function leave(user: TestUser, groupId: string) {
  return app.inject({
    method: "DELETE",
    url: `/groups/${groupId}/members/me`,
    headers: authHeaders(user),
  });
}

function removeMember(actor: TestUser, groupId: string, target: TestUser) {
  return app.inject({
    method: "DELETE",
    url: `/groups/${groupId}/members/${target.userId}`,
    headers: authHeaders(actor),
  });
}

function get(user: TestUser, url: string) {
  return app.inject({ method: "GET", url, headers: authHeaders(user) });
}

async function count(query: Promise<Array<{ count: number }>>): Promise<number> {
  const [row] = await query;
  return row?.count ?? 0;
}

const journeysCount = () =>
  count(cleaner.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM safe_journeys`);
const groupsOf = async (journeyId: string) =>
  (
    await cleaner.sql<{ group_id: string }[]>`
      SELECT group_id FROM safe_journey_groups WHERE journey_id = ${journeyId}
      ORDER BY created_at, group_id`
  ).map((row) => row.group_id);
const primaryOf = async (journeyId: string) =>
  (
    await cleaner.sql<{ group_id: string }[]>`
      SELECT group_id FROM safe_journeys WHERE id = ${journeyId}`
  )[0]?.group_id;

async function connect(user: TestUser): Promise<RealtimeTestClient> {
  const client = await connectRealtime(wsUrl, user.accessToken);
  openClients.push(client);
  return client;
}

const ofType = (type: string, journeyId: string) => (event: RealtimeEvent) =>
  event.type === type && (event.data as { journeyId?: string }).journeyId === journeyId;

const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

// ------------------------------------------------------------------
// Criação
// ------------------------------------------------------------------

describe("Criação com vários grupos", () => {
  it("um, dois e três grupos: sempre UM trajeto, grupos na ordem do pedido", async () => {
    const w = await world();
    const names = { [w.A]: "Família", [w.B]: "Trabalho", [w.C]: "Amigos" };
    for (const groupIds of [[w.A], [w.B, w.A], [w.C, w.A, w.B]]) {
      const journey = (await created(w.ana, groupIds)) as {
        id: string;
        groupId: string;
        groupName: string;
        groups: Array<{ id: string; name: string }>;
        status: string;
      };
      expect(journey.status).toBe("ACTIVE");
      // Grupo exibido ao dono (legado): o principal = o primeiro do pedido.
      expect(journey.groupId).toBe(groupIds[0]);
      expect(journey.groupName).toBe(names[groupIds[0] as string]);
      expect(journey.groups).toEqual(groupIds.map((id) => ({ id, name: names[id] })));
      expect(await groupsOf(journey.id)).toEqual(groupIds);
      // Um trajeto não-finalizado por usuário continua valendo.
      const second = await create(w.ana, [w.A]);
      expect(second.statusCode).toBe(409);
      expect(second.json().code).toBe("JOURNEY_ALREADY_ACTIVE");
      expect((await journeyAction(app, w.ana, journey.id, "cancel")).statusCode).toBe(200);
    }
    expect(await journeysCount()).toBe(3);
  });

  it("grupo inexistente, de outra pessoa ou de que saiu: recusa o pedido inteiro, sem criar nada", async () => {
    const w = await world();
    const unknown = await create(w.ana, [w.A, randomUUID()]);
    const foreign = await create(w.ana, [w.A, w.ottoGroup]);
    expect((await leave(w.ana, w.C)).statusCode).toBe(204);
    const formerMember = await create(w.ana, [w.A, w.B, w.C]);
    for (const res of [unknown, foreign, formerMember]) {
      expect(res.statusCode).toBe(404);
      // Mesma resposta em todos os casos: não diz qual grupo nem se existe.
      expect(errorBodyWithoutRequestId(res)).toEqual(errorBodyWithoutRequestId(unknown));
      expect(res.json().code).toBe("GROUP_NOT_FOUND");
    }
    expect(await journeysCount()).toBe(0);
    expect(await count(cleaner.sql`SELECT count(*)::int AS count FROM idempotency_keys`)).toBe(0);
    expect(
      await count(
        cleaner.sql`SELECT count(*)::int AS count FROM outbox_events WHERE aggregate_type = 'JOURNEY'`,
      ),
    ).toBe(0);
  });

  it("grupos repetidos valem uma vez; formato inválido é recusado", async () => {
    const w = await world();
    const deduped = await created(w.ana, [w.A, w.A, w.B, w.A.toUpperCase()]);
    expect(await groupsOf(deduped.id)).toEqual([w.A, w.B]);
    expect((await journeyAction(app, w.ana, deduped.id, "cancel")).statusCode).toBe(200);

    const tooMany = Array.from({ length: 11 }, () => randomUUID());
    for (const body of [
      { groupId: w.A, groupIds: [w.A], durationMinutes: 30 },
      { groupIds: [], durationMinutes: 30 },
      { groupIds: tooMany, durationMinutes: 30 },
      { groupIds: ["nao-e-uuid"], durationMinutes: 30 },
      { groupIds: w.A, durationMinutes: 30 },
      { durationMinutes: 30 },
    ]) {
      const res = await postJourney(app, w.ana, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().code).toBe("VALIDATION_ERROR");
    }
    expect(await journeysCount()).toBe(1);
  });

  it("flag desligada (padrão): um grupo funciona; vários → 409 sem criar nada", async () => {
    const w = await world();
    const capabilitiesOff = await flagOffApp.inject({
      method: "GET",
      url: "/journeys/capabilities",
      headers: authHeaders(w.ana),
    });
    expect(capabilitiesOff.json()).toEqual({ multiGroup: false, maxGroups: 1 });
    expect((await get(w.ana, "/journeys/capabilities")).json()).toEqual({
      multiGroup: true,
      maxGroups: 10,
    });

    const several = await create(w.ana, [w.A, w.B], {}, randomUUID(), flagOffApp);
    expect(several.statusCode).toBe(409);
    expect(several.json().code).toBe("MULTI_GROUP_JOURNEY_UNAVAILABLE");
    expect(await journeysCount()).toBe(0);

    // O mesmo grupo repetido é UM grupo: permitido com a flag desligada.
    const single = await create(w.ana, [w.A, w.A], {}, randomUUID(), flagOffApp);
    expect(single.statusCode, single.payload).toBe(201);
    expect(single.json().groups).toEqual([{ id: w.A, name: "Família" }]);
  });

  it("app 0.1.0 (6): corpo legado com groupId e expectedArrivalAt; respostas mantêm groupId/groupName", async () => {
    const w = await world();
    for (const target of [app, flagOffApp]) {
      const res = await postJourney(target, w.ana, {
        groupId: w.A,
        destinationLabel: "Casa",
        expectedArrivalAt: arriveIn(30),
      });
      expect(res.statusCode, res.payload).toBe(201);
      const journey = res.json();
      expect(journey).toMatchObject({ groupId: w.A, groupName: "Família", status: "ACTIVE" });
      expect(await groupsOf(journey.id)).toEqual([w.A]);
      // Quem vê pelo grupo recebe o mesmo formato de sempre.
      const seen = await getJourney(app, w.bia, journey.id);
      expect(seen.json()).toMatchObject({ groupId: w.A, groupName: "Família" });
      const list = await get(w.bia, `/groups/${w.A}/journeys`);
      expect(list.json().map((row: { id: string }) => row.id)).toContain(journey.id);
      expect((await journeyAction(app, w.ana, journey.id, "cancel")).json()).toMatchObject({
        status: "CANCELLED",
        cancellationReason: "OWNER",
      });
    }
  });
});

// ------------------------------------------------------------------
// Idempotência e concorrência
// ------------------------------------------------------------------

describe("Idempotência e concorrência", () => {
  it("replay: mesma chave → mesmo trajeto; ordem dos grupos não muda a intenção; outro conjunto → 409", async () => {
    const w = await world();
    const key = randomUUID();
    const first = await create(w.ana, [w.A, w.B], {}, key);
    expect(first.statusCode).toBe(201);
    const again = await create(w.ana, [w.B, w.A, w.B], {}, key);
    expect(again.statusCode).toBe(201);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.json().id).toBe(first.json().id);
    const other = await create(w.ana, [w.A, w.C], {}, key);
    expect(other.statusCode).toBe(409);
    expect(other.json().code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await journeysCount()).toBe(1);
    // Replay não republica a criação.
    expect(
      await count(
        cleaner.sql`SELECT count(*)::int AS count FROM outbox_events WHERE event_type = 'REALTIME_JOURNEY_CREATED'`,
      ),
    ).toBe(1);
  });

  it("groupId (legado) e groupIds com o mesmo grupo são o mesmo pedido", async () => {
    const w = await world();
    const key = randomUUID();
    const legacy = await postJourney(app, w.ana, { groupId: w.A, durationMinutes: 30 }, key);
    expect(legacy.statusCode).toBe(201);
    const modern = await create(w.ana, [w.A], {}, key);
    expect(modern.statusCode).toBe(201);
    expect(modern.headers["idempotent-replayed"]).toBe("true");
    expect(modern.json().id).toBe(legacy.json().id);
  });

  it("criações simultâneas com chaves diferentes: um trajeto só, com os grupos do vencedor", async () => {
    const w = await world();
    const sets = [[w.A, w.B], [w.B, w.C], [w.A], [w.C, w.A, w.B], [w.B]];
    const results = await Promise.all(sets.map((groupIds) => create(w.ana, groupIds)));
    const winners = results.filter((res) => res.statusCode === 201);
    expect(winners).toHaveLength(1);
    for (const res of results.filter((r) => r.statusCode !== 201)) {
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("JOURNEY_ALREADY_ACTIVE");
    }
    const winner = winners[0]!.json();
    expect(await journeysCount()).toBe(1);
    expect(await groupsOf(winner.id)).toEqual(winner.groups.map((g: { id: string }) => g.id));
  });

  it("mesma chave em paralelo: todos recebem o mesmo trajeto", async () => {
    const w = await world();
    const key = randomUUID();
    const results = await Promise.all([1, 2, 3].map(() => create(w.ana, [w.A, w.B], {}, key)));
    const ids = new Set(results.map((res) => res.json().id));
    expect(results.every((res) => res.statusCode === 201)).toBe(true);
    expect(ids.size).toBe(1);
    expect(await journeysCount()).toBe(1);
  });
});

// ------------------------------------------------------------------
// Visibilidade e isolamento
// ------------------------------------------------------------------

describe("Visibilidade: cada pessoa só vê os grupos dela", () => {
  it("nomes e ids de outros grupos nunca vazam; externo recebe o mesmo 404 de um id inexistente", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B, w.C]);

    expect((await getJourney(app, w.ana, journey.id)).json().groups).toHaveLength(3);

    const bia = await getJourney(app, w.bia, journey.id);
    expect(bia.json()).toMatchObject({ groupId: w.A, groupName: "Família" });
    expect(bia.json().groups).toEqual([{ id: w.A, name: "Família" }]);
    for (const leak of [w.B, w.C, "Trabalho", "Amigos"]) expect(bia.payload).not.toContain(leak);

    const caio = await getJourney(app, w.caio, journey.id);
    expect(caio.json()).toMatchObject({ groupId: w.B, groupName: "Trabalho" });
    expect(caio.json().groups).toEqual([{ id: w.B, name: "Trabalho" }]);
    for (const leak of [w.A, w.C, "Família", "Amigos"]) expect(caio.payload).not.toContain(leak);

    // Eva está em A e B: vê os dois (são dela), nunca C.
    const eva = await getJourney(app, w.eva, journey.id);
    expect(eva.json().groups.map((g: { id: string }) => g.id)).toEqual([w.A, w.B]);
    expect(eva.payload).not.toContain(w.C);

    // Na lista de um grupo, o grupo exibido é o da lista.
    const listB = await get(w.eva, `/groups/${w.B}/journeys`);
    expect(listB.json()[0]).toMatchObject({ id: journey.id, groupId: w.B });

    const outsider = await getJourney(app, w.otto, journey.id);
    const missing = await getJourney(app, w.otto, randomUUID());
    expect(outsider.statusCode).toBe(404);
    expect(errorBodyWithoutRequestId(outsider)).toEqual(errorBodyWithoutRequestId(missing));
    expect((await get(w.otto, `/groups/${w.A}/journeys`)).statusCode).toBe(404);
    expect((await get(w.otto, "/journeys")).json()).toEqual([]);
  });

  it("um grupo não encerra nem altera o trajeto para os outros", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B]);
    // Bia é DONA do grupo A, mas não do trajeto.
    expect((await journeyAction(app, w.bia, journey.id, "cancel")).statusCode).toBe(403);
    expect((await journeyAction(app, w.bia, journey.id, "arrive")).statusCode).toBe(403);
    expect((await removeGroup(w.bia, journey.id, w.A)).statusCode).toBe(403);
    expect((await removeGroup(w.bia, journey.id, w.B)).statusCode).toBe(403);
    expect((await removeGroup(w.otto, journey.id, w.A)).statusCode).toBe(404);
    expect(await groupsOf(journey.id)).toEqual([w.A, w.B]);
    expect((await getJourney(app, w.caio, journey.id)).json().status).toBe("ACTIVE");
  });

  it("localização ao vivo: os membros de todos os grupos leem; externo não", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    expect(
      (await sendJourneyLocation(app, w.ana, journey.id, syntheticJourneyPoint(0))).statusCode,
    ).toBe(201);
    for (const viewer of [w.bia, w.caio, w.eva]) {
      const state = await get(viewer, `/journeys/${journey.id}/live-location`);
      expect(state.statusCode).toBe(200);
      expect(state.json().latest).not.toBeNull();
      expect((await get(viewer, `/journeys/${journey.id}/live-location/history`)).statusCode).toBe(
        200,
      );
    }
    for (const url of ["live-location", "live-location/history", "device-status"]) {
      expect((await get(w.otto, `/journeys/${journey.id}/${url}`)).statusCode).toBe(404);
    }
    // Só existe UMA sessão de localização, qualquer que seja o número de grupos.
    expect(
      await count(
        cleaner.sql`SELECT count(*)::int AS count FROM journey_location_sessions WHERE journey_id = ${journey.id}`,
      ),
    ).toBe(1);
  });
});

// ------------------------------------------------------------------
// Remoção individual
// ------------------------------------------------------------------

describe("Parar de compartilhar com um grupo", () => {
  it("quem só via pelo grupo perde o acesso na hora; os demais, a localização e o status seguem", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/journeys/${journey.id}/device-status/start`,
          headers: authHeaders(w.ana),
          payload: {},
        })
      ).statusCode,
    ).toBe(201);

    const res = await removeGroup(w.ana, journey.id, w.B);
    expect(res.statusCode, res.payload).toBe(200);
    expect(res.json().groups).toEqual([{ id: w.A, name: "Família" }]);

    for (const url of ["", "/live-location", "/live-location/history", "/device-status"]) {
      expect((await get(w.caio, `/journeys/${journey.id}${url}`)).statusCode, url).toBe(404);
    }
    expect((await get(w.caio, `/groups/${w.B}/journeys`)).json()).toEqual([]);
    // Eva ainda vê por A (e só A).
    expect((await getJourney(app, w.eva, journey.id)).json().groups).toEqual([
      { id: w.A, name: "Família" },
    ]);
    expect((await get(w.bia, `/journeys/${journey.id}/live-location`)).json().status).toBe(
      "ACTIVE",
    );
    expect((await get(w.bia, `/journeys/${journey.id}/device-status`)).statusCode).toBe(200);
    const [share] = await cleaner.sql<{ status: string }[]>`
      SELECT status FROM activity_device_status WHERE journey_id = ${journey.id}`;
    expect(share?.status).toBe("ACTIVE");

    // Repetir não muda nada (idempotente).
    const again = await removeGroup(w.ana, journey.id, w.B);
    expect(again.statusCode).toBe(200);
    expect(again.json().groups).toHaveLength(1);

    await drainOutbox(app);
    const audit = await cleaner.sql<{ metadata: Record<string, unknown>; group_id: string }[]>`
      SELECT metadata, group_id FROM audit_events WHERE event_type = 'JOURNEY_GROUP_REMOVED'`;
    expect(audit).toEqual([{ metadata: { source: "owner" }, group_id: w.B }]);
  });

  it("o último grupo não sai: 409 JOURNEY_LAST_GROUP — cancelar o trajeto é o caminho", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B]);
    expect((await removeGroup(w.ana, journey.id, w.A)).statusCode).toBe(200);
    const last = await removeGroup(w.ana, journey.id, w.B);
    expect(last.statusCode).toBe(409);
    expect(last.json().code).toBe("JOURNEY_LAST_GROUP");
    expect(await groupsOf(journey.id)).toEqual([w.B]);
    // Tirar o grupo principal reaponta o principal para o que sobrou.
    expect(await primaryOf(journey.id)).toBe(w.B);
    expect((await getJourney(app, w.ana, journey.id)).json().groupId).toBe(w.B);
  });

  it("trajeto finalizado, grupo malformado e grupo que não está no trajeto", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B]);
    expect((await removeGroup(w.ana, journey.id, "nao-e-uuid")).statusCode).toBe(404);
    const notThere = await removeGroup(w.ana, journey.id, w.C);
    expect(notThere.statusCode).toBe(200);
    expect(notThere.json().groups).toHaveLength(2);
    expect((await journeyAction(app, w.ana, journey.id, "arrive")).statusCode).toBe(200);
    const finished = await removeGroup(w.ana, journey.id, w.B);
    expect(finished.statusCode).toBe(409);
    expect(finished.json().code).toBe("JOURNEY_NOT_ACTIVE");
  });

  it("remoções concorrentes nunca tiram os dois últimos grupos", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B]);
    const results = await Promise.all([
      removeGroup(w.ana, journey.id, w.A),
      removeGroup(w.ana, journey.id, w.B),
    ]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(await groupsOf(journey.id)).toHaveLength(1);
  });

  it("realtime: só o grupo tirado (e o dono) é avisado, com o próprio id", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B]);
    await drainOutbox(app);
    const [ana, bia, caio] = await Promise.all([connect(w.ana), connect(w.bia), connect(w.caio)]);
    expect((await removeGroup(w.ana, journey.id, w.B)).statusCode).toBe(200);
    await drainOutbox(app);
    const removed = await caio.waitForEvent(ofType("JOURNEY_GROUP_REMOVED", journey.id));
    expect(removed.data).toEqual({ journeyId: journey.id, groupId: w.B, userId: w.ana.userId });
    await ana.waitForEvent(ofType("JOURNEY_GROUP_REMOVED", journey.id));
    await bia.expectNoEvent(ofType("JOURNEY_GROUP_REMOVED", journey.id));
  });
});

// ------------------------------------------------------------------
// Saída, expulsão e exclusão de grupos
// ------------------------------------------------------------------

describe("Saída, expulsão e exclusão de grupos", () => {
  it("membro que sai do único grupo pelo qual via perde o acesso", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.B, w.C]);
    expect((await getJourney(app, w.eva, journey.id)).statusCode).toBe(200);
    expect((await leave(w.eva, w.B)).statusCode).toBe(204);
    expect((await getJourney(app, w.eva, journey.id)).statusCode).toBe(404);
    expect((await getJourney(app, w.duda, journey.id)).statusCode).toBe(200);
  });

  it("dono sai de um grupo: o trajeto segue nos outros, com localização e status do aparelho", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: `/journeys/${journey.id}/device-status/start`,
      headers: authHeaders(w.ana),
      payload: {},
    });
    expect((await leave(w.ana, w.B)).statusCode).toBe(204);
    const view = (await getJourney(app, w.ana, journey.id)).json();
    expect(view.status).toBe("ACTIVE");
    expect(view.groups).toEqual([{ id: w.A, name: "Família" }]);
    expect((await getJourney(app, w.caio, journey.id)).statusCode).toBe(404);
    expect((await get(w.bia, `/journeys/${journey.id}/live-location`)).json().status).toBe(
      "ACTIVE",
    );
    const [share] = await cleaner.sql<{ status: string }[]>`
      SELECT status FROM activity_device_status WHERE journey_id = ${journey.id}`;
    expect(share?.status).toBe("ACTIVE");
    await drainOutbox(app);
    const [audit] = await cleaner.sql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_events WHERE event_type = 'JOURNEY_GROUP_REMOVED'`;
    expect(audit?.metadata).toEqual({ source: "membership_lost" });
  });

  it("dono removido do grupo principal: o principal é reapontado e o trajeto segue", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B]);
    expect((await removeMember(w.bia, w.A, w.ana)).statusCode).toBe(204);
    expect(await primaryOf(journey.id)).toBe(w.B);
    const view = (await getJourney(app, w.ana, journey.id)).json();
    expect(view).toMatchObject({ status: "ACTIVE", groupId: w.B, groupName: "Trabalho" });
    expect((await getJourney(app, w.bia, journey.id)).statusCode).toBe(404);
    expect((await getJourney(app, w.caio, journey.id)).statusCode).toBe(200);
  });

  it("dono perde o último grupo: o trajeto é cancelado (NO_GROUPS) sem nada ativo sobrando", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: `/journeys/${journey.id}/device-status/start`,
      headers: authHeaders(w.ana),
      payload: {},
    });
    await drainOutbox(app);
    const ana = await connect(w.ana);

    expect((await removeMember(w.bia, w.A, w.ana)).statusCode).toBe(204);

    const view = (await getJourney(app, w.ana, journey.id)).json();
    expect(view).toMatchObject({ status: "CANCELLED", cancellationReason: "NO_GROUPS" });
    expect((await get(w.ana, `/journeys/${journey.id}/live-location`)).json().status).toBe(
      "STOPPED",
    );
    const shares = await cleaner.sql<{ status: string }[]>`
      SELECT status FROM activity_device_status WHERE journey_id = ${journey.id}`;
    expect(shares.map((row) => row.status)).toEqual(["STOPPED"]);
    expect((await getJourney(app, w.bia, journey.id)).statusCode).toBe(404);
    // A dona continua vendo o próprio histórico.
    expect((await get(w.ana, "/journeys")).json().map((j: { id: string }) => j.id)).toEqual([
      journey.id,
    ]);
    await drainOutbox(app);
    await ana.waitForEvent(ofType("JOURNEY_CANCELLED", journey.id));
    const [audit] = await cleaner.sql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_events WHERE event_type = 'JOURNEY_CANCELLED'`;
    expect(audit?.metadata).toEqual({ reason: "no_groups" });
    // E pode começar outro trajeto.
    expect((await create(w.ana, [w.B])).statusCode).toBe(201);
  });

  it("Codex P2: UUID do grupo em maiúsculas na URL — saída e remoção tratam como o mesmo grupo", async () => {
    const w = await world();
    // Único grupo: sair com o id em maiúsculas cancela (NO_GROUPS), como em minúsculas.
    const single = await created(w.ana, [w.C], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, single.id)).statusCode).toBe(201);
    expect((await leave(w.ana, w.C.toUpperCase())).statusCode).toBe(204);
    const cancelled = (await getJourney(app, w.ana, single.id)).json();
    expect(cancelled).toMatchObject({ status: "CANCELLED", cancellationReason: "NO_GROUPS" });
    expect((await get(w.ana, `/journeys/${single.id}/live-location`)).json().status).toBe(
      "STOPPED",
    );
    // Remoção individual com o id em maiúsculas tira o grupo (não é "não está no trajeto").
    const shared = await created(w.ana, [w.A, w.B]);
    const removed = await removeGroup(w.ana, shared.id, w.A.toUpperCase());
    expect(removed.statusCode).toBe(200);
    expect(await groupsOf(shared.id)).toEqual([w.B]);
    expect(await primaryOf(shared.id)).toBe(w.B);
    // Lista do grupo com o id em maiúsculas: mesmo resultado, com o grupo da lista.
    const list = await get(w.bia, `/groups/${w.A.toUpperCase()}/journeys`);
    expect(list.json().map((j: { id: string }) => j.id)).not.toContain(shared.id);
    const listB = await get(w.caio, `/groups/${w.B.toUpperCase()}/journeys`);
    expect(listB.json()[0]).toMatchObject({ id: shared.id, groupId: w.B });
    // E o último grupo, em maiúsculas, continua protegido.
    const last = await removeGroup(w.ana, shared.id, w.B.toUpperCase());
    expect(last.statusCode).toBe(409);
    expect(last.json().code).toBe("JOURNEY_LAST_GROUP");
  });

  it("apagar um grupo (gatilho) não destrói um trajeto ainda compartilhado com outro", async () => {
    const w = await world();
    const shared = await created(w.ana, [w.A, w.B]);
    const onlyA = await created(w.eva, [w.A]);
    await cleaner.sql`DELETE FROM trusted_groups WHERE id = ${w.A}`;
    expect(await primaryOf(shared.id)).toBe(w.B);
    expect(await groupsOf(shared.id)).toEqual([w.B]);
    expect((await getJourney(app, w.caio, shared.id)).json().status).toBe("ACTIVE");
    // O trajeto cujo ÚNICO grupo era o apagado cai, como antes.
    expect(await primaryOf(onlyA.id)).toBeUndefined();
  });

  it("exclusão de conta apaga os grupos um a um: trajeto com outro grupo sobrevive", async () => {
    const w = await world();
    const fabio = await registerUser(app, { name: "Fábio" });
    const g1 = await createGroup(app, fabio, "Um");
    const g2 = await createGroup(app, fabio, "Dois");
    await addMember(app, fabio, g1, w.ana);
    await addMember(app, fabio, g2, w.ana);
    const journey = await created(w.ana, [g1, g2, w.C]);
    expect((await journeyAction(app, w.ana, journey.id, "arrive")).statusCode).toBe(200);
    expect((await leave(w.ana, g1)).statusCode).toBe(204);
    expect((await leave(w.ana, g2)).statusCode).toBe(204);
    const deleted = await app.inject({
      method: "POST",
      url: "/me/delete-account",
      headers: authHeaders(fabio),
      payload: { password: fabio.password },
    });
    expect(deleted.statusCode, deleted.payload).toBe(204);
    expect(await groupsOf(journey.id)).toEqual([w.C]);
    expect(await primaryOf(journey.id)).toBe(w.C);
    expect((await getJourney(app, w.duda, journey.id)).json().status).toBe("ARRIVED");
  });
});

// ------------------------------------------------------------------
// Entrega: realtime e push
// ------------------------------------------------------------------

describe("Entrega a todos os grupos, uma vez por pessoa", () => {
  it("criação e chegada: cada pessoa recebe UM evento, com um grupo dela", async () => {
    const w = await world();
    const clients = {
      ana: await connect(w.ana),
      bia: await connect(w.bia),
      caio: await connect(w.caio),
      duda: await connect(w.duda),
      eva: await connect(w.eva),
      otto: await connect(w.otto),
    };
    const journey = await created(w.ana, [w.A, w.B, w.C]);
    await drainOutbox(app);
    const expected = { ana: w.A, bia: w.A, caio: w.B, duda: w.C, eva: w.A };
    for (const type of ["JOURNEY_CREATED", "JOURNEY_ARRIVED"]) {
      if (type === "JOURNEY_ARRIVED") {
        expect((await journeyAction(app, w.ana, journey.id, "arrive")).statusCode).toBe(200);
        await drainOutbox(app);
      }
      for (const [name, groupId] of Object.entries(expected)) {
        const client = clients[name as keyof typeof clients];
        const event = await client.waitForEvent(ofType(type, journey.id));
        expect(event.data).toEqual({ journeyId: journey.id, groupId, userId: w.ana.userId });
      }
      await settle();
      for (const name of Object.keys(expected)) {
        const client = clients[name as keyof typeof clients];
        expect(client.events.filter(ofType(type, journey.id)), `${name} ${type}`).toHaveLength(1);
      }
      expect(clients.otto.events.filter(ofType(type, journey.id))).toHaveLength(0);
    }
  });

  it("atraso pelo scheduler: um vencimento, um push por aparelho mesmo em vários grupos", async () => {
    const w = await world();
    const devices = {
      ana: await registerActiveDevice(app, w.ana),
      bia: await registerActiveDevice(app, w.bia),
      caio: await registerActiveDevice(app, w.caio),
      duda: await registerActiveDevice(app, w.duda),
      eva: await registerActiveDevice(app, w.eva),
      otto: await registerActiveDevice(app, w.otto),
    };
    const journey = await created(w.ana, [w.A, w.B, w.C]);
    await expireJourney(cleaner.sql, journey.id);
    expect(await app.journeyScheduler.runOnce()).toBe(1);
    expect(await app.journeyScheduler.runOnce()).toBe(0);
    push.reset();
    await drainOutbox(app);

    const overdue = push.messages.filter((m) => m.data?.type === "SAFE_JOURNEY_OVERDUE");
    expect(overdue.map((m) => m.to).sort()).toEqual(
      [devices.bia, devices.caio, devices.duda, devices.eva].map((d) => d.token).sort(),
    );
    const groupOf = (token: string) => overdue.find((m) => m.to === token)?.data?.groupId;
    expect(groupOf(devices.bia.token)).toBe(w.A);
    expect(groupOf(devices.caio.token)).toBe(w.B);
    expect(groupOf(devices.duda.token)).toBe(w.C);
    expect(groupOf(devices.eva.token)).toBe(w.A);
    // Sem nome de grupo, de pessoa ou id de outro grupo no conteúdo.
    for (const message of overdue) {
      expect(JSON.stringify(message)).not.toMatch(/Família|Trabalho|Amigos|Ana/);
    }
    expect(
      await count(
        cleaner.sql`SELECT count(*)::int AS count FROM outbox_events WHERE event_type = 'PUSH_JOURNEY_OVERDUE'`,
      ),
    ).toBe(1);
  });

  it("retry legítimo depois de falha do provedor: ainda um push por aparelho", async () => {
    const w = await world();
    const eva = await registerActiveDevice(app, w.eva);
    const bia = await registerActiveDevice(app, w.bia);
    const journey = await created(w.ana, [w.A, w.B]);
    await expireJourney(cleaner.sql, journey.id);
    await app.journeyScheduler.runOnce();
    for (const device of [eva, bia]) push.setResult(device.token, "failed", "Timeout");
    await drainOutbox(app);
    push.reset();

    const reopen = () => cleaner.sql`
      UPDATE outbox_events
         SET status = 'PENDING', processed_at = NULL, available_at = now() - interval '1 second'
       WHERE event_type = 'PUSH_JOURNEY_OVERDUE'`;
    await reopen();
    await drainOutbox(app);
    expect(push.messages.map((m) => m.to).sort()).toEqual([bia.token, eva.token].sort());

    // Evento já aceito e processado de novo (ex.: lease recuperado): ninguém
    // recebe duas vezes (ADR 0023).
    push.reset();
    await reopen();
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
  });

  it("revalida na entrega: quem saiu de todos os grupos do trajeto antes do envio não recebe", async () => {
    const w = await world();
    const eva = await registerActiveDevice(app, w.eva);
    const caio = await registerActiveDevice(app, w.caio);
    const journey = await created(w.ana, [w.A, w.B]);
    await expireJourney(cleaner.sql, journey.id);
    await app.journeyScheduler.runOnce();
    // Entre o commit e o envio, Eva sai de A e B.
    expect((await leave(w.eva, w.A)).statusCode).toBe(204);
    expect((await leave(w.eva, w.B)).statusCode).toBe(204);
    push.reset();
    await drainOutbox(app);
    const tokens = push.messages.map((m) => m.to);
    expect(tokens).toContain(caio.token);
    expect(tokens).not.toContain(eva.token);
  });

  it("entrada na área do Local Seguro: um aviso por aparelho, para todos os grupos", async () => {
    const w = await world();
    const devices = [
      await registerActiveDevice(app, w.bia),
      await registerActiveDevice(app, w.caio),
      await registerActiveDevice(app, w.eva),
    ];
    const place = await app.inject({
      method: "POST",
      url: "/safe-places",
      headers: authHeaders(w.ana),
      payload: { name: "Casa", latitude: -30.5, longitude: -40.5, radiusMeters: 150 },
    });
    expect(place.statusCode).toBe(201);
    const journey = await created(w.ana, [w.A, w.B], {
      destinationSafePlaceId: place.json().id,
      liveLocationEnabled: true,
    });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    await ageLatestJourneyPoint(cleaner.sql, journey.id);
    const inside = await sendJourneyLocation(app, w.ana, journey.id, {
      clientUpdateId: randomUUID(),
      latitude: -30.5,
      longitude: -40.5,
      accuracy: 10,
      capturedAt: new Date().toISOString(),
    });
    expect(inside.statusCode).toBe(201);
    push.reset();
    await drainOutbox(app);
    const entered = push.messages.filter(
      (m) => m.data?.type === "SAFE_JOURNEY_DESTINATION_AREA_ENTERED",
    );
    expect(entered.map((m) => m.to).sort()).toEqual(devices.map((d) => d.token).sort());
  });

  it("status do aparelho: realtime para todos os grupos; grupo tirado deixa de receber", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B]);
    await drainOutbox(app);
    const [bia, caio] = await Promise.all([connect(w.bia), connect(w.caio)]);
    const started = await app.inject({
      method: "POST",
      url: `/journeys/${journey.id}/device-status/start`,
      headers: authHeaders(w.ana),
      payload: {},
    });
    expect(started.statusCode).toBe(201);
    await drainOutbox(app);
    const statusEvent = ofType("ACTIVITY_DEVICE_STATUS_UPDATED", journey.id);
    expect((await bia.waitForEvent(statusEvent)).data).toMatchObject({ groupId: w.A });
    expect((await caio.waitForEvent(statusEvent)).data).toMatchObject({ groupId: w.B });

    expect((await removeGroup(w.ana, journey.id, w.B)).statusCode).toBe(200);
    await drainOutbox(app);
    const before = caio.events.filter(statusEvent).length;
    await app.inject({
      method: "POST",
      url: `/journeys/${journey.id}/device-status/stop`,
      headers: authHeaders(w.ana),
      payload: {},
    });
    await drainOutbox(app);
    await settle();
    expect(caio.events.filter(statusEvent)).toHaveLength(before);
    expect(bia.events.filter(statusEvent).length).toBeGreaterThan(1);
  });
});

// ------------------------------------------------------------------
// Migração, exportação
// ------------------------------------------------------------------

describe("Migração 0015 e exportação", () => {
  it("backfill: trajeto anterior à tabela ganha o grupo em que foi criado, sem duplicar", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A]);
    // Simula um registro anterior à migração: sem associação.
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${journey.id}`;
    const migration = readFileSync(
      new URL("../drizzle/0015_multi_group_journeys.sql", import.meta.url),
      "utf8",
    );
    const backfill = migration
      .split("--> statement-breakpoint")
      .find((statement) => statement.includes('INSERT INTO "safe_journey_groups"'));
    expect(backfill).toBeDefined();
    await cleaner.sql.unsafe(backfill as string);
    await cleaner.sql.unsafe(backfill as string);
    expect(await groupsOf(journey.id)).toEqual([w.A]);
    expect((await getJourney(app, w.bia, journey.id)).statusCode).toBe(200);
  });

  it("exportação de dados traz os grupos de cada trajeto da própria pessoa", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.B, w.A]);
    const res = await get(w.ana, "/me/privacy/export");
    expect(res.statusCode).toBe(200);
    const exported = res.json().journeys.find((j: { id: string }) => j.id === journey.id);
    expect(exported).toMatchObject({ groupId: w.B, groupIds: [w.B, w.A] });
  });
});

/**
 * Endurecimento de privacidade (ADR 0021): a associação só vale enquanto o DONO
 * continua membro do grupo. "Saída pela API anterior" = a participação some sem
 * a associação ser desfeita — o que a API anterior, ainda no ar durante o
 * deploy (a 0015 roda antes de a nova subir), faz ao sair ou remover alguém.
 */
describe("Associação antiga nunca restabelece acesso", () => {
  const dropMembership = (userId: string, groupId: string) =>
    cleaner.sql`DELETE FROM group_memberships WHERE user_id = ${userId} AND group_id = ${groupId}`;
  const startBattery = (user: TestUser, journeyId: string) =>
    app.inject({
      method: "POST",
      url: `/journeys/${journeyId}/device-status/start`,
      headers: authHeaders(user),
      payload: {},
    });
  const memberPaths = (journeyId: string) =>
    ["", "/live-location", "/live-location/history", "/device-status"].map(
      (path) => `/journeys/${journeyId}${path}`,
    );
  const groupListIds = async (user: TestUser, groupId: string) =>
    ((await get(user, `/groups/${groupId}/journeys`)).json() as Array<{ id: string }>).map(
      (journey) => journey.id,
    );

  it("saída pela API anterior: o grupo não vê trajeto, localização, histórico, bateria nem lista", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    expect(
      (await sendJourneyLocation(app, w.ana, journey.id, syntheticJourneyPoint())).statusCode,
    ).toBe(201);
    expect((await startBattery(w.ana, journey.id)).statusCode).toBe(201);
    expect((await get(w.bia, `/journeys/${journey.id}/live-location`)).statusCode).toBe(200);

    await dropMembership(w.ana.userId, w.A);

    for (const viewer of [w.bia, w.eva]) {
      for (const path of memberPaths(journey.id)) {
        expect((await get(viewer, path)).statusCode, path).toBe(404);
      }
      expect(await groupListIds(viewer, w.A)).not.toContain(journey.id);
    }
    // A própria dona não vê mais o grupo como "compartilhado com".
    expect((await getJourney(app, w.ana, journey.id)).json().groups).toEqual([]);
  });

  it("outbox pendente: atraso enfileirado antes da saída não chega por push nem realtime ao grupo", async () => {
    const w = await world();
    await registerActiveDevice(app, w.bia);
    await registerActiveDevice(app, w.eva);
    const journey = await created(w.ana, [w.A]);
    await expireJourney(cleaner.sql, journey.id);
    expect(await app.journeyScheduler.runOnce()).toBe(1);
    const bia = await connect(w.bia);
    await dropMembership(w.ana.userId, w.A);
    push.reset();
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    await bia.expectNoEvent(ofType("JOURNEY_OVERDUE", journey.id));
    // Retry do mesmo evento também não entrega.
    await cleaner.sql`
      UPDATE outbox_events SET status = 'PENDING', processed_at = NULL,
             available_at = now() - interval '1 second'
       WHERE event_type IN ('PUSH_JOURNEY_OVERDUE', 'REALTIME_JOURNEY_OVERDUE')`;
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    await bia.expectNoEvent(ofType("JOURNEY_OVERDUE", journey.id));
  });

  it("reconciliação: único grupo para trás → cancelado NO_GROUPS antes de vencer, GPS e bateria encerrados", async () => {
    const w = await world();
    await registerActiveDevice(app, w.bia);
    const journey = await created(w.ana, [w.A], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    expect((await startBattery(w.ana, journey.id)).statusCode).toBe(201);
    await drainOutbox(app);
    const ana = await connect(w.ana);
    await dropMembership(w.ana.userId, w.A);
    await expireJourney(cleaner.sql, journey.id);
    push.reset();

    // Reconcilia ANTES do vencimento: nada vence, ninguém é avisado de atraso.
    expect(await app.journeyScheduler.runOnce()).toBe(0);
    const view = (await getJourney(app, w.ana, journey.id)).json();
    expect(view).toMatchObject({ status: "CANCELLED", cancellationReason: "NO_GROUPS" });
    expect(await groupsOf(journey.id)).toEqual([]);
    expect((await get(w.ana, `/journeys/${journey.id}/live-location`)).json().status).toBe(
      "STOPPED",
    );
    const shares = await cleaner.sql<{ status: string; battery_level: number | null }[]>`
      SELECT status, battery_level FROM activity_device_status WHERE journey_id = ${journey.id}`;
    expect(shares).toEqual([{ status: "STOPPED", battery_level: null }]);
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    await ana.waitForEvent(ofType("JOURNEY_CANCELLED", journey.id));
    // O GPS do app é recusado a partir daqui.
    expect(
      (await sendJourneyLocation(app, w.ana, journey.id, syntheticJourneyPoint(1))).statusCode,
    ).toBe(409);
    // Idempotente: a próxima rodada não encontra nada.
    expect(await app.journeyScheduler.runOnce()).toBe(0);
    expect(await groupsOf(journey.id)).toEqual([]);
  });

  it("reconciliação com outro grupo válido: só a associação antiga sai; o trajeto continua", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    await dropMembership(w.ana.userId, w.A);
    // O dono não consegue tirar o último grupo VÁLIDO deixando só o antigo.
    const last = await removeGroup(w.ana, journey.id, w.B);
    expect(last.statusCode).toBe(409);
    expect(last.json().code).toBe("JOURNEY_LAST_GROUP");

    await app.journeyScheduler.runOnce();
    expect(await groupsOf(journey.id)).toEqual([w.B]);
    expect(await primaryOf(journey.id)).toBe(w.B);
    expect((await getJourney(app, w.ana, journey.id)).json().status).toBe("ACTIVE");
    expect((await getJourney(app, w.bia, journey.id)).statusCode).toBe(404);
    expect((await get(w.caio, `/journeys/${journey.id}/live-location`)).json().status).toBe(
      "ACTIVE",
    );
  });

  it("trajeto criado pela API anterior (sem associação): recebe só o grupo de criação", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A]);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${journey.id}`;
    expect((await getJourney(app, w.bia, journey.id)).statusCode).toBe(404);
    await app.journeyScheduler.runOnce();
    // Nunca outro grupo (Ana também está em B e C).
    expect(await groupsOf(journey.id)).toEqual([w.A]);
    expect((await getJourney(app, w.bia, journey.id)).statusCode).toBe(200);
    expect((await getJourney(app, w.caio, journey.id)).statusCode).toBe(404);
  });

  it("Codex P2: criado pela API anterior e finalizado antes da reconciliação — recebe o grupo de criação", async () => {
    const w = await world();
    const arrived = await created(w.ana, [w.A], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, arrived.id)).statusCode).toBe(201);
    expect(
      (await sendJourneyLocation(app, w.ana, arrived.id, syntheticJourneyPoint())).statusCode,
    ).toBe(201);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${arrived.id}`;
    expect((await journeyAction(app, w.ana, arrived.id, "arrive")).statusCode).toBe(200);
    const cancelled = await created(w.ana, [w.B]);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${cancelled.id}`;
    expect((await journeyAction(app, w.ana, cancelled.id, "cancel")).statusCode).toBe(200);
    expect((await getJourney(app, w.bia, arrived.id)).statusCode).toBe(404);

    await app.journeyScheduler.runOnce();

    expect(await groupsOf(arrived.id)).toEqual([w.A]);
    expect(await groupsOf(cancelled.id)).toEqual([w.B]);
    expect((await getJourney(app, w.bia, arrived.id)).statusCode).toBe(200);
    expect((await get(w.bia, `/journeys/${arrived.id}/live-location/history`)).statusCode).toBe(
      200,
    );
    expect(await groupListIds(w.bia, w.A)).toContain(arrived.id);
    expect(await groupListIds(w.caio, w.B)).toContain(cancelled.id);
    // Nunca outro grupo, e nada muda no estado finalizado.
    expect((await getJourney(app, w.ana, arrived.id)).json().status).toBe("ARRIVED");
    expect((await getJourney(app, w.caio, arrived.id)).statusCode).toBe(404);
  });

  it("Codex P2: dona sai do grupo depois de finalizar — quem está com a tela aberta é avisado (realtime)", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A], { liveLocationEnabled: true });
    expect((await journeyAction(app, w.ana, journey.id, "arrive")).statusCode).toBe(200);
    await drainOutbox(app);
    const bia = await connect(w.bia);
    const caio = await connect(w.caio);

    expect((await leave(w.ana, w.A)).statusCode).toBe(204);
    await drainOutbox(app);

    const removed = await bia.waitForEvent(ofType("JOURNEY_GROUP_REMOVED", journey.id));
    expect(removed.data).toMatchObject({ journeyId: journey.id, groupId: w.A });
    await caio.expectNoEvent(ofType("JOURNEY_GROUP_REMOVED", journey.id));
    // A recarga disparada pelo evento já não vê o trajeto; nada é apagado.
    expect((await getJourney(app, w.bia, journey.id)).statusCode).toBe(404);
    expect(await groupsOf(journey.id)).toEqual([w.A]);
    // Só realtime: a auditoria de "grupo tirado" não muda o histórico finalizado.
    expect(
      await count(
        cleaner.sql`SELECT count(*)::int AS count FROM audit_events
          WHERE event_type = 'JOURNEY_GROUP_REMOVED' AND target_id = ${journey.id}`,
      ),
    ).toBe(0);
  });

  it("Codex P2: finalizados sem conserto não ocupam o lote da reconciliação", async () => {
    const w = await world();
    // 3 legados finalizados de quem já saiu do grupo de criação (sem conserto)…
    for (let i = 0; i < 3; i += 1) {
      const legacy = await created(w.eva, [w.B]);
      await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${legacy.id}`;
      expect((await journeyAction(app, w.eva, legacy.id, "arrive")).statusCode).toBe(200);
    }
    await dropMembership(w.eva.userId, w.B);
    // …e um trajeto ATIVO sem associação, criado depois (o reparável).
    const active = await created(w.ana, [w.A]);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${active.id}`;

    // Lote de 2: antes, os 3 finalizados sem conserto ocupavam todas as vagas.
    await reconcileJourneyGroups(app.db, new Date(), 2);

    expect(await groupsOf(active.id)).toEqual([w.A]);
    expect((await getJourney(app, w.bia, active.id)).statusCode).toBe(200);
  });

  it("Codex P2: trajeto vencido ainda sem grupo válido não vence (nem perde o aviso) antes do reparo", async () => {
    const w = await world();
    const bia = await registerActiveDevice(app, w.bia);
    const journey = await created(w.ana, [w.A]);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${journey.id}`;
    await expireJourney(cleaner.sql, journey.id);

    // Vencimento isolado (como se o reparo tivesse ficado fora do lote): adiado.
    expect(await markOverdueBatch(app.db, new Date(), 10)).toEqual([]);
    expect((await getJourney(app, w.ana, journey.id)).json().status).toBe("ACTIVE");

    // Próximo ciclo: reconcilia, depois vence — e o grupo é avisado.
    push.reset();
    expect(await app.journeyScheduler.runOnce()).toBe(1);
    await drainOutbox(app);
    const overdue = push.messages.filter((m) => m.data?.type === "SAFE_JOURNEY_OVERDUE");
    expect(overdue.map((m) => m.to)).toEqual([bia.token]);
  });

  it("Codex P2: a reconciliação repara primeiro os trajetos em andamento", async () => {
    const w = await world();
    const finished = await created(w.eva, [w.B]);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${finished.id}`;
    expect((await journeyAction(app, w.eva, finished.id, "arrive")).statusCode).toBe(200);
    const active = await created(w.ana, [w.A]);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${active.id}`;

    await reconcileJourneyGroups(app.db, new Date(), 1);

    expect(await groupsOf(active.id)).toEqual([w.A]);
    expect(await groupsOf(finished.id)).toEqual([]);
    await reconcileJourneyGroups(app.db, new Date(), 1);
    expect(await groupsOf(finished.id)).toEqual([w.B]);
  });

  it("Codex P2: varredura da bateria não encerra trajeto legado ainda sem associação (dona no grupo)", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A]);
    expect((await startBattery(w.ana, journey.id)).statusCode).toBe(201);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${journey.id}`;
    // Ana sai de OUTRO grupo (C): nada a ver com este trajeto.
    expect((await leave(w.ana, w.C)).statusCode).toBe(204);
    await app.deviceStatusScheduler.runOnce();
    const shares = await cleaner.sql<{ status: string }[]>`
      SELECT status FROM activity_device_status WHERE journey_id = ${journey.id}`;
    expect(shares.map((row) => row.status)).toEqual(["ACTIVE"]);
    // Reparado, o grupo de criação volta a ver, com a bateria ainda ativa.
    await app.journeyScheduler.runOnce();
    expect(await groupsOf(journey.id)).toEqual([w.A]);
    expect((await get(w.bia, `/journeys/${journey.id}/device-status`)).statusCode).toBe(200);
  });

  it("varredura da bateria: legado sem associação de quem saiu do grupo de criação é encerrado", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A]);
    expect((await startBattery(w.ana, journey.id)).statusCode).toBe(201);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${journey.id}`;
    await dropMembership(w.ana.userId, w.A);
    await app.deviceStatusScheduler.runOnce();
    const shares = await cleaner.sql<{ status: string; stop_reason: string | null }[]>`
      SELECT status, stop_reason FROM activity_device_status WHERE journey_id = ${journey.id}`;
    expect(shares).toEqual([{ status: "STOPPED", stop_reason: "ACCESS_LOST" }]);
  });

  it("finalizado sem associação: nada é reassociado se o compartilhamento foi revogado ou a dona saiu", async () => {
    const w = await world();
    // Revogado de propósito: cancelado por ficar sem grupos (NO_GROUPS).
    const revoked = await created(w.ana, [w.C]);
    expect((await leave(w.ana, w.C)).statusCode).toBe(204);
    expect((await getJourney(app, w.ana, revoked.id)).json().cancellationReason).toBe("NO_GROUPS");
    await addMember(app, w.duda, w.C, w.ana);
    // Legado finalizado de quem já não é membro do grupo de criação.
    const legacy = await created(w.ana, [w.A]);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${legacy.id}`;
    expect((await journeyAction(app, w.ana, legacy.id, "arrive")).statusCode).toBe(200);
    await dropMembership(w.ana.userId, w.A);

    await app.journeyScheduler.runOnce();

    expect(await groupsOf(revoked.id)).toEqual([]);
    expect(await groupsOf(legacy.id)).toEqual([]);
    expect((await getJourney(app, w.duda, revoked.id)).statusCode).toBe(404);
    expect((await getJourney(app, w.bia, legacy.id)).statusCode).toBe(404);
  });

  it("trajeto sem associação de quem já saiu do grupo de criação: cancelado NO_GROUPS", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    await cleaner.sql`DELETE FROM safe_journey_groups WHERE journey_id = ${journey.id}`;
    await dropMembership(w.ana.userId, w.A);
    await app.journeyScheduler.runOnce();
    expect((await getJourney(app, w.ana, journey.id)).json()).toMatchObject({
      status: "CANCELLED",
      cancellationReason: "NO_GROUPS",
    });
    expect(await groupsOf(journey.id)).toEqual([]);
    expect((await get(w.ana, `/journeys/${journey.id}/live-location`)).json().status).toBe(
      "STOPPED",
    );
  });

  it("legítimo: dono continua no grupo — a reconciliação não muda nada", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A, w.B], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    const [before] = await cleaner.sql<{ updated_at: Date }[]>`
      SELECT updated_at FROM safe_journeys WHERE id = ${journey.id}`;
    await app.journeyScheduler.runOnce();
    const [after] = await cleaner.sql<{ updated_at: Date }[]>`
      SELECT updated_at FROM safe_journeys WHERE id = ${journey.id}`;
    expect(after?.updated_at.getTime()).toBe(before?.updated_at.getTime());
    expect(await groupsOf(journey.id)).toEqual([w.A, w.B]);
    expect((await get(w.bia, `/journeys/${journey.id}/live-location`)).json().status).toBe(
      "ACTIVE",
    );
  });

  it("histórico: finalizado de quem saiu do grupo some para o grupo (inclusive a localização) e fica com a dona", async () => {
    const w = await world();
    const journey = await created(w.ana, [w.A], { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, w.ana, journey.id)).statusCode).toBe(201);
    expect(
      (await sendJourneyLocation(app, w.ana, journey.id, syntheticJourneyPoint())).statusCode,
    ).toBe(201);
    expect((await journeyAction(app, w.ana, journey.id, "arrive")).statusCode).toBe(200);
    expect(
      (await get(w.bia, `/journeys/${journey.id}/live-location`)).json().latest,
    ).not.toBeNull();

    expect((await leave(w.ana, w.A)).statusCode).toBe(204);

    for (const path of memberPaths(journey.id)) {
      expect((await get(w.bia, path)).statusCode, path).toBe(404);
    }
    expect(await groupListIds(w.bia, w.A)).not.toContain(journey.id);
    // Nada apagado: a linha, a associação histórica e o ponto continuam (retenção).
    expect(await groupsOf(journey.id)).toEqual([w.A]);
    expect(
      await count(
        cleaner.sql`SELECT count(*)::int AS count FROM journey_location_updates WHERE journey_id = ${journey.id}`,
      ),
    ).toBe(1);
    const own = (await getJourney(app, w.ana, journey.id)).json();
    expect(own).toMatchObject({ status: "ARRIVED", groupId: w.A });
    expect(own.groups).toEqual([]);
  });
});
