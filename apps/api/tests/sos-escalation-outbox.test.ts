import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { newIdempotencyKey, postAlert } from "./helpers/alerts.js";
import { drainOutbox, makeClaimable, outboxRows } from "./helpers/outbox.js";
import { registerActiveDevice } from "./helpers/push.js";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import { ALERT_NOTIFICATION_TITLE } from "../src/modules/notifications/alert-notifications.service.js";
import { ESCALATION_MESSAGES } from "../src/modules/notifications/alert-escalation-notifications.service.js";
import { OutboxWorker } from "../src/outbox/outbox-worker.js";

/**
 * Escalonamento de SOS × outbox (ADR 0019, endurecimento): o que acontece
 * quando o SCHEDULER segue funcionando mas a ENTREGA (worker ou provedor) para.
 *
 * Antes da correção, os dois primeiros cenários falhavam: com a entrega parada
 * nos três prazos, a volta disparava os três reforços em sequência; e desligar
 * o recurso não impedia um reforço já enfileirado de sair.
 *
 * Relógio simulado para o scheduler; a outbox usa o relógio real.
 */

const cleaner = createCleaner();
const push = new FakePushProvider();
let offsetMs = 0;
const clock = () => new Date(Date.now() + offsetMs);
let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp({
    pushProvider: push,
    sosEscalation: { enabled: true, stepsSeconds: [30, 60, 120], now: clock },
  });
});
afterAll(async () => {
  await app.close();
  await cleaner.close();
});

let creator: TestUser;
let member: TestUser;
let groupId: string;
let memberToken: string;

beforeEach(async () => {
  await cleaner.truncate();
  push.reset();
  offsetMs = 0;
  app.sosEscalation.enabled = true;
  creator = await registerUser(app, { name: "Felipe" });
  member = await registerUser(app, { name: "Ana" });
  groupId = await createGroup(app, creator, "Família");
  await addMember(app, creator, groupId, member);
  memberToken = (await registerActiveDevice(app, member)).token;
  await drainOutbox(app);
  push.reset();
});

const reinforcementTitles = () => {
  const titles = new Set(Object.values(ESCALATION_MESSAGES).map((m) => m.title));
  return push.messages.map((m) => m.title).filter((t) => titles.has(t));
};
const originalPushes = () => push.messages.filter((m) => m.title === ALERT_NOTIFICATION_TITLE);

/** Só o scheduler anda (a entrega fica parada). */
async function schedulerAt(seconds: number): Promise<void> {
  offsetMs = seconds * 1000;
  await app.sosEscalationScheduler.runOnce();
}

async function createSos(): Promise<string> {
  const res = await postAlert(app, creator, { groupId }, newIdempotencyKey());
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

async function delivery(alertId: string) {
  return cleaner.sql<
    Array<{ step: number; status: string; dispatched: boolean; discarded: boolean }>
  >`
    SELECT step, status::text, dispatched_at IS NOT NULL AS dispatched,
           discarded_at IS NOT NULL AS discarded
      FROM alert_escalation_steps WHERE alert_id = ${alertId} ORDER BY step
  `;
}

/** Torna todos os eventos pendentes elegíveis já (simula o fim do backoff). */
async function releaseBackoff(): Promise<void> {
  for (const row of await outboxRows(cleaner.sql)) {
    if (row.status === "PENDING") await makeClaimable(cleaner.sql, row.id);
  }
}

describe("Entrega parada enquanto o scheduler segue", () => {
  it("worker parado nos três prazos: na volta sai só o reforço mais recente (e o SOS original)", async () => {
    const alertId = await createSos();
    await schedulerAt(31);
    await schedulerAt(61);
    await schedulerAt(121);
    expect(await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION")).toHaveLength(3);

    await drainOutbox(app); // worker volta
    expect(originalPushes()).toHaveLength(1);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[3].title]);
    expect(await delivery(alertId)).toEqual([
      { step: 1, status: "REQUESTED", dispatched: false, discarded: true },
      { step: 2, status: "REQUESTED", dispatched: false, discarded: true },
      { step: 3, status: "REQUESTED", dispatched: true, discarded: false },
    ]);
    // Os obsoletos foram encerrados como processados: nenhum retry volta.
    const events = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
    expect(events.every((e) => e.status === "PROCESSED")).toBe(true);
    const view = (
      await app.inject({ method: "GET", url: `/alerts/${alertId}`, headers: authHeaders(member) })
    ).json();
    expect(view.escalation).toMatchObject({
      status: "REINFORCEMENT_DISPATCHED",
      reinforcementsDispatched: 1,
      reinforcementsQueued: 0,
    });
  });

  it("provedor fora durante os reforços: retries obsoletos não saem; o mais recente sai na volta", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();

    for (const second of [31, 61, 121]) {
      await schedulerAt(second);
      push.failNext(); // provedor indisponível na tentativa deste ciclo
      await app.outboxWorker.runOnce();
    }
    expect(reinforcementTitles()).toEqual([]);

    await releaseBackoff(); // provedor volta e os retries ficam elegíveis
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[3].title]);
    expect((await delivery(alertId)).map((d) => d.dispatched)).toEqual([false, false, true]);
  });

  it("queda entre o envio e a marcação: a etapa vira despachada, sem reenviar", async () => {
    const alertId = await createSos();
    await schedulerAt(31);
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
    push.reset();
    // Estado deixado pela queda: entrega registrada, etapa e evento em aberto.
    await cleaner.sql`
      UPDATE alert_escalation_steps SET dispatched_at = NULL WHERE alert_id = ${alertId}`;
    await cleaner.sql`
      UPDATE outbox_events
         SET status = 'PENDING', processed_at = NULL, available_at = now() - interval '1 second'
       WHERE event_type = 'PUSH_ALERT_ESCALATION'`;
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    expect((await delivery(alertId))[0]).toMatchObject({ dispatched: true, discarded: false });
  });

  it("dois workers concorrentes na recuperação: um único reforço (o mais recente)", async () => {
    await createSos();
    await schedulerAt(31);
    await schedulerAt(61);
    await schedulerAt(121);
    const second = new OutboxWorker({
      db: app.db,
      pushProvider: push,
      emailProvider: app.emailProvider,
      realtime: app.realtime,
      appSiteUrl: "https://safecircle.invalid",
      isSosEscalationEnabled: () => app.sosEscalation.enabled,
      log: app.log,
    });
    await Promise.all([app.outboxWorker.runOnce(), second.runOnce(), app.outboxWorker.runOnce()]);
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[3].title]);
    expect(originalPushes()).toHaveLength(1);
  });

  it("confirmação humana durante a indisponibilidade: nada do que estava na fila sai", async () => {
    const alertId = await createSos();
    await schedulerAt(31);
    await schedulerAt(61);
    const ack = await app.inject({
      method: "PUT",
      url: `/alerts/${alertId}/acknowledgement`,
      headers: authHeaders(member),
      payload: { type: "GOING_TO_HELP" },
    });
    expect(ack.statusCode).toBe(200);
    await drainOutbox(app);
    expect(originalPushes()).toHaveLength(1);
    expect(reinforcementTitles()).toEqual([]);
    expect((await delivery(alertId)).map((d) => d.status)).toEqual([
      "REQUESTED",
      "REQUESTED",
      "STOPPED_ACKNOWLEDGED",
    ]);
  });

  it("encerramento durante a indisponibilidade: nada do que estava na fila sai", async () => {
    const alertId = await createSos();
    await schedulerAt(31);
    await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/cancel`,
      headers: authHeaders(creator),
    });
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([]);
    expect((await delivery(alertId))[0]).toMatchObject({ dispatched: false, discarded: true });
  });
});

describe("Desativação efetiva", () => {
  it("reforço já na fila é descartado; o push ORIGINAL do SOS sai normalmente", async () => {
    const alertId = await createSos(); // o push original ainda está na fila
    await schedulerAt(31);
    app.sosEscalation.enabled = false;
    await drainOutbox(app);
    expect(originalPushes()).toHaveLength(1);
    expect(reinforcementTitles()).toEqual([]);
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
    expect(event?.status).toBe("PROCESSED"); // retry obsoleto não volta
    const alert = (
      await app.inject({ method: "GET", url: `/alerts/${alertId}`, headers: authHeaders(creator) })
    ).json();
    expect(alert.status).toBe("ACTIVE"); // só o criador encerra
  });

  it("retry pendente de quando estava ligado não é retomado depois de desligar", async () => {
    await createSos();
    await drainOutbox(app);
    push.reset();
    await schedulerAt(31);
    push.failNext();
    await app.outboxWorker.runOnce(); // falha transitória → retry agendado
    app.sosEscalation.enabled = false;
    await releaseBackoff();
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([]);
  });

  it("reativação não envia etapas descartadas nem encerradas", async () => {
    const alertId = await createSos();
    await schedulerAt(31);
    app.sosEscalation.enabled = false;
    await drainOutbox(app);
    await schedulerAt(40); // scheduler desligado encerra as futuras
    app.sosEscalation.enabled = true;
    await schedulerAt(61);
    await schedulerAt(121);
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([]);
    expect(await delivery(alertId)).toEqual([
      { step: 1, status: "REQUESTED", dispatched: false, discarded: true },
      { step: 2, status: "STOPPED_DISABLED", dispatched: false, discarded: false },
      { step: 3, status: "STOPPED_DISABLED", dispatched: false, discarded: false },
    ]);
    // Alerta NOVO depois de reativar escala normalmente.
    await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/resolve`,
      headers: authHeaders(creator),
    });
    await createSos();
    await schedulerAt(200); // três prazos vencidos juntos: anti-rajada
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[3].title]);
  });
});

describe("Preservação do que é legítimo", () => {
  it("retry da etapa vigente não é suprimido", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();
    await schedulerAt(31);
    push.failNext();
    await app.outboxWorker.runOnce();
    expect(reinforcementTitles()).toEqual([]);
    await releaseBackoff();
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
    expect((await delivery(alertId))[0]).toMatchObject({ dispatched: true, discarded: false });
  });

  it("retry do push ORIGINAL do SOS não é afetado pelo escalonamento", async () => {
    await createSos();
    push.failNext();
    await app.outboxWorker.runOnce(); // original falha
    await schedulerAt(31);
    await releaseBackoff();
    await drainOutbox(app);
    expect(originalPushes()).toHaveLength(1);
    expect(reinforcementTitles()).toEqual([ESCALATION_MESSAGES[1].title]);
  });

  it("reforço já repassado não é repetido se o evento for reprocessado", async () => {
    const alertId = await createSos();
    await schedulerAt(31);
    await drainOutbox(app);
    expect(reinforcementTitles()).toHaveLength(1);
    // Simula a entrega at-least-once: o mesmo evento volta para a fila.
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
    await cleaner.sql`UPDATE outbox_events SET status = 'PENDING', processed_at = NULL WHERE id = ${event!.id}`;
    await makeClaimable(cleaner.sql, event!.id);
    await drainOutbox(app);
    expect(reinforcementTitles()).toHaveLength(1);
    expect((await delivery(alertId))[0]).toMatchObject({ dispatched: true });
  });

  it("repasse e descarte gravados depois avisam os apps por realtime (a tela não faz polling)", async () => {
    // Regressão (revisão do PR #60): o realtime do scheduler saía ANTES do
    // repasse; sem um novo aviso, a tela ficava em "na fila" para sempre.
    const alertId = await createSos();
    await drainOutbox(app);
    await schedulerAt(31);
    await drainOutbox(app);
    const realtime = async () =>
      (await outboxRows(cleaner.sql, "REALTIME_ALERT_ESCALATION_UPDATED")).filter(
        (r) => (r.payload as { alertId?: string }).alertId === alertId,
      );
    const afterDispatch = await realtime();
    expect(afterDispatch).toHaveLength(2); // solicitado (scheduler) + repassado (entrega)
    const pushEvent = (await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION"))[0]!;
    expect(afterDispatch[1]!.created_at.getTime()).toBeGreaterThanOrEqual(
      pushEvent.created_at.getTime(),
    );
    expect(afterDispatch.every((r) => r.status === "PROCESSED")).toBe(true);
    expect(
      (
        await app.inject({ method: "GET", url: `/alerts/${alertId}`, headers: authHeaders(member) })
      ).json().escalation.status,
    ).toBe("REINFORCEMENT_DISPATCHED");

    // Descarte (etapa superada) também avisa.
    await schedulerAt(61);
    await schedulerAt(121);
    await drainOutbox(app);
    expect((await realtime()).length).toBeGreaterThanOrEqual(5);
    // Reprocessar não gera aviso novo (nada mudou).
    const before = (await realtime()).length;
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
    await cleaner.sql`UPDATE outbox_events SET status = 'PENDING', processed_at = NULL WHERE id = ${event!.id}`;
    await makeClaimable(cleaner.sql, event!.id);
    await drainOutbox(app);
    expect((await realtime()).length).toBe(before);
  });

  it("compatível com o versionCode 6: payload de navegação igual ao do SOS", async () => {
    const alertId = await createSos();
    await schedulerAt(31);
    await drainOutbox(app);
    const reinforcement = push.messages.find((m) => m.title === ESCALATION_MESSAGES[1].title);
    expect(reinforcement?.to).toBe(memberToken);
    expect(reinforcement?.data).toEqual({ type: "EMERGENCY_ALERT", alertId, groupId });
    expect(reinforcement?.channelId).toBe("emergency");
    // App antigo: PUT sem `explicit` continua aceito.
    const ack = await app.inject({
      method: "PUT",
      url: `/alerts/${alertId}/acknowledgement`,
      headers: authHeaders(member),
      payload: { type: "SEEN" },
    });
    expect(ack.statusCode).toBe(200);
  });
});

describe("Encerramento sem entrega atualiza o acompanhamento (revisão do PR #60)", () => {
  const escalationOf = async (alertId: string) =>
    (
      await app.inject({ method: "GET", url: `/alerts/${alertId}`, headers: authHeaders(member) })
    ).json().escalation;
  const realtimeCount = async (alertId: string) =>
    (await outboxRows(cleaner.sql, "REALTIME_ALERT_ESCALATION_UPDATED")).filter(
      (r) => (r.payload as { alertId?: string }).alertId === alertId,
    ).length;

  it("reforço que EXPIRA na fila é registrado como descartado e avisa por realtime", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await schedulerAt(31);
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
    await cleaner.sql`UPDATE outbox_events SET expires_at = now() - interval '1 hour' WHERE id = ${event!.id}`;
    const before = await realtimeCount(alertId);
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([]);
    // A outbox encerra expirados como PROCESSED sem chamar o handler (by design).
    expect((await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION"))[0]?.status).toBe("PROCESSED");
    expect((await delivery(alertId))[0]).toMatchObject({ dispatched: false, discarded: true });
    expect(await realtimeCount(alertId)).toBe(before + 1);
    expect((await escalationOf(alertId)).reinforcementsQueued).toBe(0);
  });

  it("reforço que vai para DEAD é descartado, e reprocessá-lo à mão não reenvia", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();
    await schedulerAt(31);
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
    await cleaner.sql`UPDATE outbox_events SET max_attempts = 1 WHERE id = ${event!.id}`;
    push.failNext();
    await app.outboxWorker.runOnce();
    expect((await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION"))[0]?.status).toBe("DEAD");
    expect((await delivery(alertId))[0]).toMatchObject({ dispatched: false, discarded: true });
    expect((await escalationOf(alertId)).reinforcementsQueued).toBe(0);

    // `outbox:retry-dead` manual: a etapa já tem desfecho final.
    await cleaner.sql`UPDATE outbox_events SET status = 'PENDING', attempt_count = 0, max_attempts = 8, available_at = now() - interval '1 second' WHERE id = ${event!.id}`;
    await drainOutbox(app);
    expect(reinforcementTitles()).toEqual([]);
  });

  it("todos os tokens inválidos: descartado (sem retry possível), não fica 'na fila'", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();
    push.setResult(memberToken, "invalidToken");
    await schedulerAt(31);
    const before = await realtimeCount(alertId);
    await drainOutbox(app);
    expect((await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION"))[0]?.status).toBe("PROCESSED");
    expect((await delivery(alertId))[0]).toMatchObject({ dispatched: false, discarded: true });
    expect(await realtimeCount(alertId)).toBeGreaterThan(before);
    const view = await escalationOf(alertId);
    expect(view.reinforcementsQueued).toBe(0);
    expect(view.reinforcementsDispatched).toBe(0);
  });
});
