import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { SYNTHETIC_LOCATION, newIdempotencyKey, postAlert } from "./helpers/alerts.js";
import { drainOutbox, outboxRows } from "./helpers/outbox.js";
import { registerActiveDevice } from "./helpers/push.js";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import {
  ALERT_NOTIFICATION_BODY,
  ALERT_NOTIFICATION_TITLE,
} from "../src/modules/notifications/alert-notifications.service.js";
import { emergencyAlertCreatedTotal, registry } from "../src/observability/metrics.js";
import { createAlertRequestHash } from "../src/modules/alerts/alerts.service.js";
import { hashRequestPayload } from "../src/shared/idempotency.js";

/**
 * SOS discreto v1 (ADR 0018): o MESMO alerta de emergência com outro modo de
 * acionamento. Estes testes provam que nada do backend foi duplicado ou
 * enfraquecido — só o campo `activationMode` é novo.
 */

const cleaner = createCleaner();
const push = new FakePushProvider();
let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp({ pushProvider: push });
});
afterAll(async () => {
  await app.close();
  await cleaner.close();
});
beforeEach(async () => {
  await cleaner.truncate();
  push.reset();
});

async function alertRows(): Promise<
  Array<{ id: string; status: string; activation_mode: string }>
> {
  return cleaner.sql<Array<{ id: string; status: string; activation_mode: string }>>`
    SELECT id, status::text, activation_mode::text FROM emergency_alerts ORDER BY created_at
  `;
}

async function createdCount(mode: "standard" | "discreet"): Promise<number> {
  const metric = await emergencyAlertCreatedTotal.get();
  return metric.values.find((v) => v.labels.activation_mode === mode)?.value ?? 0;
}

let owner: TestUser;
let member: TestUser;
let outsider: TestUser;
let groupId: string;

beforeEach(async () => {
  owner = await registerUser(app, { name: "Felipe" });
  member = await registerUser(app, { name: "Ana" });
  outsider = await registerUser(app);
  groupId = await createGroup(app, owner, "Família");
  await addMember(app, owner, groupId, member);
  await createGroup(app, outsider, "Outro grupo");
});

describe("POST /alerts — activationMode", () => {
  it("cliente antigo (sem o campo) cria STANDARD", async () => {
    const res = await postAlert(app, member, { groupId });
    expect(res.statusCode).toBe(201);
    expect(res.json().activationMode).toBe("STANDARD");
    expect((await alertRows())[0]?.activation_mode).toBe("STANDARD");
  });

  it("STANDARD explícito cria STANDARD", async () => {
    const res = await postAlert(app, member, { groupId, activationMode: "STANDARD" });
    expect(res.statusCode).toBe(201);
    expect(res.json().activationMode).toBe("STANDARD");
  });

  it("DISCREET cria o MESMO tipo de alerta ACTIVE, com localização inicial", async () => {
    const res = await postAlert(app, member, {
      groupId,
      activationMode: "DISCREET",
      location: SYNTHETIC_LOCATION,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      groupId,
      status: "ACTIVE",
      activationMode: "DISCREET",
      createdBy: { id: member.userId },
      location: { latitude: SYNTHETIC_LOCATION.latitude },
    });
    const rows = await alertRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "ACTIVE", activation_mode: "DISCREET" });
  });

  it("valores fora da lista são rejeitados (400 VALIDATION_ERROR) sem criar nada", async () => {
    for (const activationMode of ["discreet", "SILENT", "", 1, null, ["DISCREET"]]) {
      const res = await postAlert(app, member, { groupId, activationMode });
      expect(res.statusCode, JSON.stringify(activationMode)).toBe(400);
      expect(res.json().code).toBe("VALIDATION_ERROR");
    }
    expect(await alertRows()).toHaveLength(0);
  });

  it("outsider não cria SOS discreto em grupo alheio (404 GROUP_NOT_FOUND)", async () => {
    const res = await postAlert(app, outsider, { groupId, activationMode: "DISCREET" });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("GROUP_NOT_FOUND");
    expect(await alertRows()).toHaveLength(0);
  });
});

describe("Idempotência com activationMode", () => {
  it("STANDARD: o hash é o mesmo de antes do SOS discreto (chaves antigas continuam valendo)", () => {
    const legacy = hashRequestPayload({ groupId, location: null });
    expect(createAlertRequestHash(groupId, null, "STANDARD")).toBe(legacy);
    expect(createAlertRequestHash(groupId, null, "DISCREET")).not.toBe(legacy);
  });

  it("chave gravada por cliente antigo: replay explícito STANDARD devolve o mesmo alerta", async () => {
    const key = newIdempotencyKey();
    const first = await postAlert(app, member, { groupId }, key);
    const replay = await postAlert(app, member, { groupId, activationMode: "STANDARD" }, key);
    expect(replay.statusCode).toBe(201);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.json().id).toBe(first.json().id);
  });

  it("DISCREET: retry com a mesma chave devolve o mesmo alerta sem novos efeitos", async () => {
    const key = newIdempotencyKey();
    const payload = { groupId, activationMode: "DISCREET" };
    const first = await postAlert(app, member, payload, key);
    const pushEventsBefore = (await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED")).length;
    const replay = await postAlert(app, member, payload, key);

    expect(replay.statusCode).toBe(201);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.json()).toMatchObject({ id: first.json().id, activationMode: "DISCREET" });
    expect(await alertRows()).toHaveLength(1);
    expect((await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED")).length).toBe(pushEventsBefore);
  });

  it("mesma chave com modo diferente é outra intenção (409 IDEMPOTENCY_KEY_REUSED)", async () => {
    const key = newIdempotencyKey();
    await postAlert(app, member, { groupId, activationMode: "DISCREET" }, key);
    const standard = await postAlert(app, member, { groupId, activationMode: "STANDARD" }, key);
    const legacy = await postAlert(app, member, { groupId }, key);
    expect(standard.statusCode).toBe(409);
    expect(standard.json().code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(legacy.statusCode).toBe(409);

    const other = newIdempotencyKey();
    await cleaner.sql`UPDATE emergency_alerts SET status = 'RESOLVED', resolved_at = now()`;
    await postAlert(app, member, { groupId }, other);
    const discreet = await postAlert(app, member, { groupId, activationMode: "DISCREET" }, other);
    expect(discreet.statusCode).toBe(409);
    expect(discreet.json().code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("concorrência com a mesma chave DISCREET cria um único alerta", async () => {
    const key = newIdempotencyKey();
    const payload = { groupId, activationMode: "DISCREET" };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => postAlert(app, member, payload, key)),
    );
    expect(results.every((r) => r.statusCode === 201)).toBe(true);
    expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
    expect(await alertRows()).toHaveLength(1);
  });
});

describe("Um alerta ACTIVE por usuário/grupo, independentemente do modo", () => {
  it("SOS discreto com SOS normal ativo → 409 ALERT_ALREADY_ACTIVE", async () => {
    expect((await postAlert(app, member, { groupId })).statusCode).toBe(201);
    const res = await postAlert(app, member, { groupId, activationMode: "DISCREET" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("ALERT_ALREADY_ACTIVE");
  });

  it("SOS normal com SOS discreto ativo → 409 ALERT_ALREADY_ACTIVE", async () => {
    expect((await postAlert(app, member, { groupId, activationMode: "DISCREET" })).statusCode).toBe(
      201,
    );
    const res = await postAlert(app, member, { groupId, activationMode: "STANDARD" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("ALERT_ALREADY_ACTIVE");
  });

  it("gestos simultâneos (chaves diferentes, modos mistos) resultam em um único ACTIVE", async () => {
    const results = await Promise.all([
      postAlert(app, member, { groupId, activationMode: "DISCREET" }),
      postAlert(app, member, { groupId, activationMode: "DISCREET" }),
      postAlert(app, member, { groupId }),
      postAlert(app, member, { groupId, activationMode: "STANDARD" }),
    ]);
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(3);
    expect((await alertRows()).filter((r) => r.status === "ACTIVE")).toHaveLength(1);
  });
});

describe("Visibilidade, anti-IDOR e permissões do SOS discreto", () => {
  let alertId: string;

  beforeEach(async () => {
    const res = await postAlert(app, member, {
      groupId,
      activationMode: "DISCREET",
      location: SYNTHETIC_LOCATION,
    });
    alertId = res.json().id;
  });

  it("o grupo vê a emergência normalmente; só o criador recebe o modo", async () => {
    const forOwner = await app.inject({
      method: "GET",
      url: `/alerts/${alertId}`,
      headers: authHeaders(owner),
    });
    expect(forOwner.statusCode).toBe(200);
    expect(forOwner.json()).toMatchObject({ status: "ACTIVE", activationMode: null });
    expect(forOwner.json().location).not.toBeNull();

    const list = await app.inject({ method: "GET", url: "/alerts", headers: authHeaders(owner) });
    expect(list.json().map((a: { id: string }) => a.id)).toContain(alertId);

    const forCreator = await app.inject({
      method: "GET",
      url: `/alerts/${alertId}`,
      headers: authHeaders(member),
    });
    expect(forCreator.json().activationMode).toBe("DISCREET");
  });

  it("outsider recebe 404 em GET, resolve e cancel", async () => {
    for (const [method, url] of [
      ["GET", `/alerts/${alertId}`],
      ["POST", `/alerts/${alertId}/resolve`],
      ["POST", `/alerts/${alertId}/cancel`],
    ] as const) {
      const res = await app.inject({ method, url, headers: authHeaders(outsider) });
      expect(res.statusCode, url).toBe(404);
      expect(res.json().code).toBe("ALERT_NOT_FOUND");
    }
  });

  it("ex-membro recebe 404 (detalhe, lista e acknowledge)", async () => {
    const former = await registerUser(app);
    await addMember(app, owner, groupId, former);
    const before = await app.inject({
      method: "GET",
      url: `/alerts/${alertId}`,
      headers: authHeaders(former),
    });
    expect(before.statusCode).toBe(200);

    const removed = await app.inject({
      method: "DELETE",
      url: `/groups/${groupId}/members/${former.userId}`,
      headers: authHeaders(owner),
    });
    expect(removed.statusCode).toBeLessThan(300);

    const detail = await app.inject({
      method: "GET",
      url: `/alerts/${alertId}`,
      headers: authHeaders(former),
    });
    expect(detail.statusCode).toBe(404);
    expect(detail.json().code).toBe("ALERT_NOT_FOUND");
    const list = await app.inject({ method: "GET", url: "/alerts", headers: authHeaders(former) });
    expect(list.json()).toEqual([]);
    const ack = await app.inject({
      method: "PUT",
      url: `/alerts/${alertId}/acknowledgement`,
      headers: authHeaders(former),
      payload: { type: "SEEN" },
    });
    expect(ack.statusCode).toBe(404);
  });

  it("acknowledge do receptor funciona igual ao SOS normal", async () => {
    const res = await app.inject({
      method: "PUT",
      url: `/alerts/${alertId}/acknowledgement`,
      headers: authHeaders(owner),
      payload: { type: "GOING_TO_HELP" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("só o criador resolve; outro membro recebe 403", async () => {
    const byOwner = await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/resolve`,
      headers: authHeaders(owner),
    });
    expect(byOwner.statusCode).toBe(403);

    const byCreator = await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/resolve`,
      headers: authHeaders(member),
    });
    expect(byCreator.statusCode).toBe(200);
    expect(byCreator.json()).toMatchObject({ status: "RESOLVED", activationMode: "DISCREET" });
  });

  it("o criador cancela o SOS discreto", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/cancel`,
      headers: authHeaders(member),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("CANCELLED");
  });
});

describe("Efeitos do SOS discreto: push, realtime, auditoria e métricas", () => {
  it("push e realtime são idênticos aos do SOS normal (sem o modo, sem coordenadas)", async () => {
    await registerActiveDevice(app, owner);
    await drainOutbox(app);
    push.reset();

    const res = await postAlert(app, member, {
      groupId,
      activationMode: "DISCREET",
      location: SYNTHETIC_LOCATION,
    });
    const alertId = res.json().id as string;

    const [pushEvent] = await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED");
    const [realtimeEvent] = await outboxRows(cleaner.sql, "REALTIME_ALERT_CREATED");
    expect(realtimeEvent?.payload).toEqual({ alertId, groupId, version: 1 });
    expect(JSON.stringify(pushEvent?.payload)).not.toMatch(/DISCREET|activation|latitude/i);

    await drainOutbox(app);
    expect(push.messages).toHaveLength(1);
    const [message] = push.messages;
    expect(message?.title).toBe(ALERT_NOTIFICATION_TITLE);
    expect(message?.body).toBe(ALERT_NOTIFICATION_BODY);
    expect(message?.data).toEqual({ type: "EMERGENCY_ALERT", alertId, groupId });
    expect(JSON.stringify(message)).not.toMatch(/discret|DISCREET|latitude|longitude/i);
  });

  it("auditoria registra ALERT_CREATED com activationMode e sem localização", async () => {
    await postAlert(app, member, {
      groupId,
      activationMode: "DISCREET",
      location: SYNTHETIC_LOCATION,
    });
    await postAlert(app, owner, { groupId });
    await drainOutbox(app);

    const rows = await cleaner.sql<Array<{ actor_user_id: string; metadata: unknown }>>`
      SELECT actor_user_id, metadata FROM audit_events WHERE event_type = 'ALERT_CREATED'
    `;
    const byActor = new Map(rows.map((r) => [r.actor_user_id, r.metadata]));
    expect(byActor.get(member.userId)).toEqual({ activationMode: "DISCREET" });
    expect(byActor.get(owner.userId)).toEqual({ activationMode: "STANDARD" });
    // Só a metadata: as linhas inteiras têm UUIDs aleatórios, que podem conter
    // sequências como "-46" e tornariam o teste não determinístico.
    const metadata = JSON.stringify(rows.map((r) => r.metadata));
    expect(metadata).not.toMatch(/latitude|longitude|accuracy/);
    expect(metadata).not.toContain(String(SYNTHETIC_LOCATION.latitude));
    expect(metadata).not.toContain(String(SYNTHETIC_LOCATION.longitude));
  });

  it("métrica por modo conta só criações reais (replay não conta)", async () => {
    const before = {
      standard: await createdCount("standard"),
      discreet: await createdCount("discreet"),
    };
    const key = newIdempotencyKey();
    await postAlert(app, member, { groupId, activationMode: "DISCREET" }, key);
    await postAlert(app, member, { groupId, activationMode: "DISCREET" }, key);
    await postAlert(app, owner, { groupId });

    expect(await createdCount("discreet")).toBe(before.discreet + 1);
    expect(await createdCount("standard")).toBe(before.standard + 1);

    // Cardinalidade fechada: só os dois rótulos, nunca IDs.
    const lines = (await registry.metrics())
      .split("\n")
      .filter((l) => l.startsWith("safecircle_emergency_alert_created_total{"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(
        /^safecircle_emergency_alert_created_total\{activation_mode="(standard|discreet)"\} \d+$/,
      );
    }
  });
});

describe("Migration 0012 — registros anteriores", () => {
  it("alerta inserido sem activation_mode (formato antigo) vale como STANDARD", async () => {
    await cleaner.sql`
      INSERT INTO emergency_alerts (group_id, created_by_user_id, status)
      VALUES (${groupId}, ${member.userId}, 'ACTIVE')
    `;
    const [row] = await alertRows();
    expect(row?.activation_mode).toBe("STANDARD");

    const res = await app.inject({
      method: "GET",
      url: `/alerts/${row?.id}`,
      headers: authHeaders(member),
    });
    expect(res.json().activationMode).toBe("STANDARD");
  });

  it("coluna é NOT NULL com default STANDARD e enum fechado", async () => {
    const [column] = await cleaner.sql<Array<{ is_nullable: string; column_default: string }>>`
      SELECT is_nullable, column_default FROM information_schema.columns
      WHERE table_name = 'emergency_alerts' AND column_name = 'activation_mode'
    `;
    expect(column?.is_nullable).toBe("NO");
    expect(column?.column_default).toContain("STANDARD");

    const labels = await cleaner.sql<Array<{ enumlabel: string }>>`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'alert_activation_mode' ORDER BY e.enumsortorder
    `;
    expect(labels.map((l) => l.enumlabel)).toEqual(["STANDARD", "DISCREET"]);

    await expect(
      cleaner.sql`
        INSERT INTO emergency_alerts (group_id, created_by_user_id, activation_mode)
        VALUES (${groupId}, ${member.userId}, 'SILENT')
      `,
    ).rejects.toThrow();
  });
});

describe("Exportação de dados inclui o modo dos próprios alertas", () => {
  it("o criador vê activationMode no export", async () => {
    await postAlert(app, member, { groupId, activationMode: "DISCREET" });
    const res = await app.inject({
      method: "GET",
      url: "/me/privacy/export",
      headers: authHeaders(member),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().alerts[0]).toMatchObject({ activationMode: "DISCREET" });
  });
});
