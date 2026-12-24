import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { SYNTHETIC_LOCATION, newIdempotencyKey, postAlert } from "./helpers/alerts.js";
import { drainOutbox, makeClaimable, outboxRows } from "./helpers/outbox.js";
import { registerActiveDevice } from "./helpers/push.js";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import { ESCALATION_MESSAGES } from "../src/modules/notifications/alert-escalation-notifications.service.js";
import { EscalationScheduler } from "../src/modules/alerts/escalation-scheduler.js";
import { registry } from "../src/observability/metrics.js";

/**
 * Escalonamento automático de SOS v1 (ADR 0019) — integração com banco real e
 * relógio SIMULADO: nenhum teste espera 30 s de verdade. O relógio do
 * scheduler anda à frente do relógio real; os prazos vivem no banco.
 */

const cleaner = createCleaner();
const push = new FakePushProvider();
let offsetMs = 0;
const clock = () => new Date(Date.now() + offsetMs);
const escalation = { enabled: true, stepsSeconds: [30, 60, 120] as const, now: clock };
let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp({ pushProvider: push, sosEscalation: { ...escalation } });
});
afterAll(async () => {
  await app.close();
  await cleaner.close();
});
beforeEach(async () => {
  await cleaner.truncate();
  push.reset();
  offsetMs = 0;
  app.sosEscalation.enabled = true;
});

/** Anda o relógio simulado até `seconds` após "agora", roda o scheduler e entrega a outbox. */
async function at(seconds: number, target: FastifyInstance = app): Promise<void> {
  offsetMs = seconds * 1000;
  await target.sosEscalationScheduler.runOnce();
  await drainOutbox(target);
}

async function steps(alertId: string): Promise<Array<{ step: number; status: string }>> {
  return cleaner.sql<Array<{ step: number; status: string }>>`
    SELECT step, status::text FROM alert_escalation_steps WHERE alert_id = ${alertId} ORDER BY step
  `;
}

function reinforcementTitles(): string[] {
  const titles = new Set(Object.values(ESCALATION_MESSAGES).map((m) => m.title));
  return push.messages.map((m) => m.title).filter((title) => titles.has(title));
}

function getAlert(user: TestUser, alertId: string) {
  return app.inject({ method: "GET", url: `/alerts/${alertId}`, headers: authHeaders(user) });
}

function ack(user: TestUser, alertId: string, type: string, explicit?: boolean) {
  return app.inject({
    method: "PUT",
    url: `/alerts/${alertId}/acknowledgement`,
    headers: authHeaders(user),
    payload: explicit === undefined ? { type } : { type, explicit },
  });
}

let creator: TestUser;
let member: TestUser;
let outsider: TestUser;
let groupId: string;
let memberToken: string;

beforeEach(async () => {
  creator = await registerUser(app, { name: "Felipe" });
  member = await registerUser(app, { name: "Ana" });
  outsider = await registerUser(app);
  groupId = await createGroup(app, creator, "Família");
  await addMember(app, creator, groupId, member);
  await createGroup(app, outsider, "Outro");
  memberToken = (await registerActiveDevice(app, member)).token;
  await registerActiveDevice(app, creator);
  await drainOutbox(app);
  push.reset();
});

async function createSos(payload: Record<string, unknown> = {}, key = newIdempotencyKey()) {
  const res = await postAlert(app, creator, { groupId, ...payload }, key);
  expect(res.statusCode, res.payload).toBe(201);
  await drainOutbox(app);
  push.reset(); // descarta o push original; os testes olham só os reforços
  return res.json().id as string;
}

describe("Reforços programados", () => {
  it("(1, 19) sem confirmação: três reforços em 30/60/120 s, mesmo alerta, que continua ACTIVE", async () => {
    const alertId = await createSos();
    expect((await getAlert(creator, alertId)).json().escalation).toMatchObject({
      status: "WAITING_CONFIRMATION",
      reinforcementsQueued: 0,
      reinforcementsDispatched: 0,
    });

    await at(29);
    expect(reinforcementTitles()).toEqual([]);
    await at(31);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
    await at(61);
    await at(121);
    expect(reinforcementTitles()).toEqual([
      ESCALATION_MESSAGES[1].title,
      ESCALATION_MESSAGES[2].title,
      ESCALATION_MESSAGES[3].title,
    ]);
    // Só membros (nunca o criador), canal de emergência, navegação para o alerta.
    for (const message of push.messages) {
      expect(message.to).toBe(memberToken);
      expect(message.channelId).toBe("emergency");
      expect(message.data).toEqual({ type: "EMERGENCY_ALERT", alertId, groupId });
    }

    await at(10_000);
    expect(reinforcementTitles()).toHaveLength(3);
    expect(await steps(alertId)).toEqual([
      { step: 1, status: "REQUESTED" },
      { step: 2, status: "REQUESTED" },
      { step: 3, status: "REQUESTED" },
    ]);
    const view = (await getAlert(member, alertId)).json();
    expect(view.status).toBe("ACTIVE");
    expect(view.escalation).toMatchObject({
      status: "REINFORCEMENT_DISPATCHED",
      reinforcementsQueued: 0,
      reinforcementsDispatched: 3,
      confirmation: null,
    });
    expect(typeof view.escalation.lastDispatchedAt).toBe("string");
    // Repassado ao provedor fica registrado por etapa (não é entrega comprovada).
    const delivery = await cleaner.sql<Array<{ dispatched: boolean; discarded: boolean }>>`
      SELECT dispatched_at IS NOT NULL AS dispatched, discarded_at IS NOT NULL AS discarded
        FROM alert_escalation_steps WHERE alert_id = ${alertId} ORDER BY step
    `;
    expect(delivery).toEqual([
      { dispatched: true, discarded: false },
      { dispatched: true, discarded: false },
      { dispatched: true, discarded: false },
    ]);
    const [{ count }] = await cleaner.sql<[{ count: number }]>`
      SELECT count(*)::int AS count FROM emergency_alerts
    `;
    expect(count).toBe(1);
  });
});

describe("Interrupção", () => {
  it("(2) confirmação antes de 30 s impede todos os reforços", async () => {
    const alertId = await createSos();
    expect((await ack(member, alertId, "GOING_TO_HELP")).statusCode).toBe(200);
    await at(31);
    await at(200);
    expect(reinforcementTitles()).toEqual([]);
    expect((await steps(alertId)).every((s) => s.status === "STOPPED_ACKNOWLEDGED")).toBe(true);
    const view = (await getAlert(creator, alertId)).json();
    expect(view.escalation).toMatchObject({
      status: "CONFIRMED",
      reinforcementsDispatched: 0,
      confirmation: { user: { id: member.userId, name: "Ana" } },
    });
  });

  it("(3) confirmação (VI explícito) após o 1º reforço impede o 2º e o 3º", async () => {
    const alertId = await createSos();
    await at(31);
    expect((await ack(member, alertId, "SEEN", true)).statusCode).toBe(200);
    await at(61);
    await at(121);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
    expect(await steps(alertId)).toEqual([
      { step: 1, status: "REQUESTED" },
      { step: 2, status: "STOPPED_ACKNOWLEDGED" },
      { step: 3, status: "STOPPED_ACKNOWLEDGED" },
    ]);
  });

  it("visto automático (SEEN sem explicit, inclusive de app antigo) NÃO é confirmação", async () => {
    const alertId = await createSos();
    expect((await ack(member, alertId, "SEEN")).statusCode).toBe(200);
    await at(31);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
    expect((await getAlert(creator, alertId)).json().escalation.confirmation).toBeNull();
    // Depois, o VI explícito confirma (e não rebaixa nada).
    await ack(member, alertId, "SEEN", true);
    await at(61);
    expect(reinforcementTitles()).toHaveLength(1);
  });

  it("(4) cancelamento interrompe", async () => {
    const alertId = await createSos();
    await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/cancel`,
      headers: authHeaders(creator),
    });
    await at(200);
    expect(reinforcementTitles()).toEqual([]);
    expect((await steps(alertId)).every((s) => s.status === "STOPPED_CLOSED")).toBe(true);
    expect((await getAlert(creator, alertId)).json().escalation.status).toBe("CLOSED");
  });

  it("(5) resolução após o 1º reforço interrompe o resto", async () => {
    const alertId = await createSos();
    await at(31);
    await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/resolve`,
      headers: authHeaders(creator),
    });
    await at(200);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
    expect((await steps(alertId)).map((s) => s.status)).toEqual([
      "REQUESTED",
      "STOPPED_CLOSED",
      "STOPPED_CLOSED",
    ]);
  });

  it("só o criador encerra: membro não resolve, e o escalonamento segue", async () => {
    const alertId = await createSos();
    const res = await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/resolve`,
      headers: authHeaders(member),
    });
    expect(res.statusCode).toBe(403);
    await at(31);
    expect(reinforcementTitles()).toHaveLength(1);
  });
});

describe("Idempotência, modos e compatibilidade", () => {
  it("(6) replay idempotente não reinicia a contagem nem cria etapas", async () => {
    const key = newIdempotencyKey();
    const alertId = await createSos({}, key);
    const before = await cleaner.sql`SELECT step, due_at FROM alert_escalation_steps ORDER BY step`;
    await at(31);
    const replay = await postAlert(app, creator, { groupId }, key);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.json().id).toBe(alertId);
    const after = await cleaner.sql`SELECT step, due_at FROM alert_escalation_steps ORDER BY step`;
    expect(after).toEqual(before);
    await at(61);
    expect(reinforcementTitles()).toEqual([
      ESCALATION_MESSAGES[1].title,
      ESCALATION_MESSAGES[2].title,
    ]);
  });

  it("(7, 16) DISCREET escala igual ao STANDARD e o push nunca revela o modo", async () => {
    const alertId = await createSos({ activationMode: "DISCREET", location: SYNTHETIC_LOCATION });
    await at(31);
    await at(61);
    await at(121);
    expect(reinforcementTitles()).toHaveLength(3);
    const raw = JSON.stringify(push.messages);
    expect(raw).not.toMatch(/discret|DISCREET|activation|latitude|longitude|Felipe/i);
    expect((await getAlert(member, alertId)).json().activationMode).toBeNull();
    const payloads = JSON.stringify(
      (await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION")).map((r) => r.payload),
    );
    expect(payloads).not.toMatch(/DISCREET|latitude|longitude/);
  });

  it("(15) cliente antigo: POST sem activationMode e PUT sem explicit continuam aceitos", async () => {
    const res = await postAlert(app, creator, { groupId });
    expect(res.statusCode).toBe(201);
    expect((await ack(member, res.json().id, "GOING_TO_HELP")).statusCode).toBe(200);
  });

  it("(18) recurso desligado: sem etapas, sem reforços, escalation null", async () => {
    app.sosEscalation.enabled = false;
    const alertId = await createSos();
    await at(500);
    expect(reinforcementTitles()).toEqual([]);
    expect(await steps(alertId)).toEqual([]);
    expect((await getAlert(creator, alertId)).json().escalation).toBeNull();
  });

  it("desligar depois: TODAS as etapas pendentes são encerradas sem envio (STOPPED_DISABLED)", async () => {
    const alertId = await createSos();
    app.sosEscalation.enabled = false;
    await at(5); // antes de qualquer prazo: a desativação já vale
    expect(reinforcementTitles()).toEqual([]);
    expect((await steps(alertId)).map((s) => s.status)).toEqual([
      "STOPPED_DISABLED",
      "STOPPED_DISABLED",
      "STOPPED_DISABLED",
    ]);
    // Regressão (revisão do PR #60): a tela aberta precisa saber da mudança.
    const realtime = await outboxRows(cleaner.sql, "REALTIME_ALERT_ESCALATION_UPDATED");
    expect(realtime.map((r) => r.payload)).toContainEqual({ alertId, groupId, version: 1 });
    const view = (await getAlert(creator, alertId)).json();
    expect(view.status).toBe("ACTIVE"); // a emergência continua até o criador encerrar
    expect(view.escalation.status).toBe("STOPPED");
    // Reativar NÃO ressuscita etapas encerradas.
    app.sosEscalation.enabled = true;
    await at(61);
    await at(500);
    expect(reinforcementTitles()).toEqual([]);
  });

  it("(14) alertas anteriores ao recurso não são escalonados retroativamente", async () => {
    await cleaner.sql`
      INSERT INTO emergency_alerts (group_id, created_by_user_id, status, activated_at)
      VALUES (${groupId}, ${creator.userId}, 'ACTIVE', now() - interval '1 hour')
    `;
    await at(500);
    expect(push.messages).toEqual([]);
    const [{ count }] = await cleaner.sql<[{ count: number }]>`
      SELECT count(*)::int AS count FROM alert_escalation_steps
    `;
    expect(count).toBe(0);
  });
});

describe("Autorização e membership", () => {
  it("(8) externo não confirma nem consulta o escalonamento", async () => {
    const alertId = await createSos();
    expect((await ack(outsider, alertId, "GOING_TO_HELP")).statusCode).toBe(404);
    const res = await getAlert(outsider, alertId);
    expect(res.statusCode).toBe(404);
    expect(res.payload).not.toContain("escalation");
    await at(31);
    expect(reinforcementTitles()).toHaveLength(1);
  });

  it("(9) ex-membro não recebe novos reforços; sem destinatários, o escalonamento para", async () => {
    const other = await registerUser(app);
    await addMember(app, creator, groupId, other);
    const otherToken = (await registerActiveDevice(app, other)).token;
    const alertId = await createSos();

    await app.inject({
      method: "DELETE",
      url: `/groups/${groupId}/members/${member.userId}`,
      headers: authHeaders(creator),
    });
    await at(31);
    expect(push.recipients).toEqual([otherToken]);
    expect(push.recipients).not.toContain(memberToken);

    await app.inject({
      method: "DELETE",
      url: `/groups/${groupId}/members/${other.userId}`,
      headers: authHeaders(creator),
    });
    push.reset();
    await at(61);
    expect(push.messages).toEqual([]);
    expect((await steps(alertId)).map((s) => s.status)).toEqual([
      "REQUESTED",
      "STOPPED_NO_RECIPIENTS",
      "STOPPED_NO_RECIPIENTS",
    ]);
  });

  it("confirmação de quem não é mais membro não conta", async () => {
    const alertId = await createSos();
    await ack(member, alertId, "SEEN");
    await app.inject({
      method: "DELETE",
      url: `/groups/${groupId}/members/${member.userId}`,
      headers: authHeaders(creator),
    });
    expect((await ack(member, alertId, "GOING_TO_HELP")).statusCode).toBe(404);
  });
});

describe("Concorrência, reinício e falhas", () => {
  it("(10) dois schedulers simultâneos não duplicam a etapa", async () => {
    const alertId = await createSos();
    offsetMs = 31_000;
    const second = new EscalationScheduler({
      db: app.db,
      log: app.log,
      isEnabled: () => true,
      now: clock,
    });
    await Promise.all([app.sosEscalationScheduler.runOnce(), second.runOnce(), second.runOnce()]);
    await drainOutbox(app);
    expect(await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION")).toHaveLength(1);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
    expect((await steps(alertId))[0]?.status).toBe("REQUESTED");
  });

  it("(11) API/worker reiniciado recupera etapas pendentes do banco", async () => {
    const alertId = await createSos();
    // "Reinício": uma instância nova, sem nada em memória da anterior.
    const restarted = await createTestApp({ pushProvider: push, sosEscalation: { ...escalation } });
    try {
      await at(31, restarted);
      expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
      expect((await steps(alertId))[0]?.status).toBe("REQUESTED");
    } finally {
      await restarted.close();
    }
  });

  it("(12) falha temporária do push segue o retry da outbox, sem nova etapa", async () => {
    await createSos();
    offsetMs = 31_000;
    await app.sosEscalationScheduler.runOnce();
    push.failNext();
    await app.outboxWorker.runOnce();
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
    expect(event?.status).toBe("PENDING");
    expect(event?.attempt_count).toBe(1);
    expect(event?.last_error_code).toBe("PUSH_PROVIDER_FAILED");
    await makeClaimable(cleaner.sql, event!.id);
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
    expect(await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION")).toHaveLength(1);
  });

  it("(13) volta após vários prazos vencidos: UM reforço (o mais recente), sem rajada", async () => {
    const alertId = await createSos();
    await at(130);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[3].title]);
    expect((await steps(alertId)).map((s) => s.status)).toEqual([
      "SUPERSEDED",
      "SUPERSEDED",
      "REQUESTED",
    ]);
  });

  it("anti-rajada vale com backlog maior que o lote (etapas de um alerta nunca se dividem)", async () => {
    // Regressão (revisão do PR #60): com limite por LINHA, um lote pegava a
    // etapa 1 de vários alertas e o seguinte a etapa 2, gerando três reforços.
    const second = await registerUser(app);
    const groupB = await createGroup(app, second, "Grupo B");
    await addMember(app, second, groupB, member);
    const first = await createSos();
    const res = await postAlert(app, second, { groupId: groupB });
    const other = res.json().id as string;
    await drainOutbox(app);
    push.reset();

    offsetMs = 130_000;
    const tiny = new EscalationScheduler({
      db: app.db,
      log: app.log,
      isEnabled: () => true,
      now: clock,
      batchSize: 1,
    });
    for (let run = 0; run < 6; run += 1) await tiny.runOnce();
    await drainOutbox(app);

    for (const alertId of [first, other]) {
      expect((await steps(alertId)).map((s) => s.status)).toEqual([
        "SUPERSEDED",
        "SUPERSEDED",
        "REQUESTED",
      ]);
    }
    expect(await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION")).toHaveLength(2);
    expect(reinforcementTitles()).toEqual([
      ESCALATION_MESSAGES[3].title,
      ESCALATION_MESSAGES[3].title,
    ]);
  });

  it("(17) confirmação concorrente com o processamento nunca gera reforço indevido", async () => {
    for (let round = 0; round < 5; round += 1) {
      await cleaner.sql`DELETE FROM emergency_alerts`;
      push.reset();
      offsetMs = 0;
      const alertId = await createSos();
      offsetMs = 31_000;
      await Promise.all([
        app.sosEscalationScheduler.runOnce(),
        ack(member, alertId, "GOING_TO_HELP"),
      ]);
      await at(200);
      const statuses = (await steps(alertId)).map((s) => s.status);
      // Ou o 1º reforço saiu ANTES da confirmação, ou nada saiu. 2º e 3º nunca.
      expect(statuses.slice(1)).toEqual(["STOPPED_ACKNOWLEDGED", "STOPPED_ACKNOWLEDGED"]);
      expect(["REQUESTED", "STOPPED_ACKNOWLEDGED"]).toContain(statuses[0]);
      expect(reinforcementTitles().length).toBeLessThanOrEqual(1);
    }
  });

  it("reforço enfileirado e alerta encerrado antes da entrega: o handler descarta", async () => {
    const alertId = await createSos();
    offsetMs = 31_000;
    await app.sosEscalationScheduler.runOnce();
    await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/resolve`,
      headers: authHeaders(creator),
    });
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([]);
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
    expect(event?.status).toBe("PROCESSED");
  });
});

describe("(20) Observabilidade sem dados sensíveis", () => {
  it("métricas com rótulos fechados e auditoria sem PII", async () => {
    const alertId = await createSos({ location: SYNTHETIC_LOCATION });
    await at(31);
    await ack(member, alertId, "GOING_TO_HELP");
    await drainOutbox(app);

    const text = await registry.metrics();
    const lines = text.split("\n").filter((l) => l.startsWith("safecircle_sos_escalation"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
      const labels = line.match(/\{([^}]*)\}/)?.[1] ?? "";
      for (const pair of labels.split(",").filter(Boolean)) {
        expect(pair).toMatch(/^(step="[1-3]"|outcome="[a-z_]+"|result="[a-z_]+"|le="[^"]+")$/);
      }
    }

    const audit = await cleaner.sql<Array<{ event_type: string; metadata: unknown }>>`
      SELECT event_type, metadata FROM audit_events
      WHERE event_type LIKE 'ALERT_ESCALATION_%' ORDER BY created_at
    `;
    expect(audit.map((a) => a.event_type)).toEqual([
      "ALERT_ESCALATION_STARTED",
      "ALERT_ESCALATION_STEP_REQUESTED",
      "ALERT_ESCALATION_STOPPED",
    ]);
    expect(audit[1]?.metadata).toEqual({ step: 1 });
    expect(audit[2]?.metadata).toEqual({ reason: "acknowledged", stepsStopped: 2 });
    const metadata = JSON.stringify(audit.map((a) => a.metadata));
    expect(metadata).not.toMatch(/latitude|longitude|Felipe|Ana|token/i);
  });
});
