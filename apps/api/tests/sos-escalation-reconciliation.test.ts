import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { newIdempotencyKey, postAlert } from "./helpers/alerts.js";
import { drainOutbox, makeClaimable, outboxRows } from "./helpers/outbox.js";
import { registerActiveDevice } from "./helpers/push.js";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import { ESCALATION_MESSAGES } from "../src/modules/notifications/alert-escalation-notifications.service.js";
import { EscalationReconciler } from "../src/modules/alerts/escalation-scheduler.js";
import { finalizeUndeliveredOutboxEvent } from "../src/outbox/handlers/index.js";
import { retryDeadEvent } from "../src/outbox/outbox.service.js";
import type { OutboxEvent } from "../src/infrastructure/database/schema.js";
import {
  schedulerFailuresTotal,
  sosEscalationDeliveryTotal,
  sosEscalationReconciledTotal,
  sosEscalationUnreconciledSteps,
} from "../src/observability/metrics.js";

/**
 * Issue #62 — reconciliação de reforços de SOS encerrados na outbox sem
 * desfecho gravado.
 *
 * O finalizador do worker (`finalizeUndeliveredOutboxEvent`) roda em melhor
 * esforço. A falha dele é simulada com um TRIGGER que faz o banco recusar a
 * gravação de `discarded_at` — o mesmo efeito de o banco cair naquele instante,
 * sem mexer no código de produção. O primeiro teste falhava antes da correção
 * (nada regularizava a etapa).
 *
 * A carência da reconciliação (30 s após o encerramento do evento) é simulada
 * recuando os horários da outbox, que usam o relógio real.
 */
const cleaner = createCleaner();
const push = new FakePushProvider();
let offsetMs = 0;
const clock = () => new Date(Date.now() + offsetMs);
let app: FastifyInstance;
let creator: TestUser;
let member: TestUser;
let groupId: string;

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
beforeEach(async () => {
  await cleaner.truncate();
  push.reset();
  offsetMs = 0;
  app.sosEscalation.enabled = true;
  creator = await registerUser(app, { name: "Felipe" });
  member = await registerUser(app, { name: "Ana" });
  groupId = await createGroup(app, creator, "Família");
  await addMember(app, creator, groupId, member);
  await registerActiveDevice(app, member);
  await drainOutbox(app);
  push.reset();
});
afterEach(async () => {
  await restoreDatabase();
});

// ------------------------------------------------------------------
// Falha simulada do banco
// ------------------------------------------------------------------

async function failDiscards(): Promise<void> {
  await cleaner.sql`
    CREATE OR REPLACE FUNCTION test62_fail_discard() RETURNS trigger AS $$
    BEGIN
      IF NEW.discarded_at IS NOT NULL AND OLD.discarded_at IS NULL THEN
        RAISE EXCEPTION 'falha simulada do banco';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`;
  await cleaner.sql`
    CREATE TRIGGER test62_fail_discard BEFORE UPDATE ON alert_escalation_steps
    FOR EACH ROW EXECUTE FUNCTION test62_fail_discard()`;
}

async function restoreDatabase(): Promise<void> {
  await cleaner.sql`DROP TRIGGER IF EXISTS test62_fail_discard ON alert_escalation_steps`;
}

// ------------------------------------------------------------------
// Utilitários
// ------------------------------------------------------------------

const reinforcementPushes = () => {
  const titles = new Set(Object.values(ESCALATION_MESSAGES).map((m) => m.title));
  return push.messages.filter((m) => titles.has(m.title));
};

async function createSos(user: TestUser = creator): Promise<string> {
  const res = await postAlert(app, user, { groupId }, newIdempotencyKey());
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

async function schedulerAt(seconds: number): Promise<void> {
  offsetMs = seconds * 1000;
  await app.sosEscalationScheduler.runOnce();
}

async function escalationEvent(alertId: string, step = 1) {
  const rows = await outboxRows(cleaner.sql, "PUSH_ALERT_ESCALATION");
  return rows.find(
    (r) =>
      r.aggregate_id === alertId &&
      (r.payload as { escalationStep?: number }).escalationStep === step,
  )!;
}

async function stepState(alertId: string, step = 1) {
  const [row] = await cleaner.sql<
    Array<{ status: string; dispatched: boolean; discarded: boolean }>
  >`
    SELECT status::text, dispatched_at IS NOT NULL AS dispatched,
           discarded_at IS NOT NULL AS discarded
      FROM alert_escalation_steps WHERE alert_id = ${alertId} AND step = ${step}`;
  return row!;
}

async function realtimeCount(alertId: string): Promise<number> {
  return (await outboxRows(cleaner.sql, "REALTIME_ALERT_ESCALATION_UPDATED")).filter(
    (r) => (r.payload as { alertId?: string }).alertId === alertId,
  ).length;
}

async function escalationView(alertId: string, user: TestUser = member) {
  return (
    await app.inject({ method: "GET", url: `/alerts/${alertId}`, headers: authHeaders(user) })
  ).json().escalation;
}

/** Simula a passagem da carência: recua os horários de encerramento na outbox. */
async function pastGrace(): Promise<void> {
  await cleaner.sql`
    UPDATE outbox_events
       SET processed_at = processed_at - interval '2 minutes',
           dead_lettered_at = dead_lettered_at - interval '2 minutes'
     WHERE event_type = 'PUSH_ALERT_ESCALATION'`;
}

/** Reforço da etapa 1 EXPIRA na fila e o finalizador falha. */
async function expiredWithFailedFinalizer(alertId: string): Promise<string> {
  await schedulerAt(31);
  const event = await escalationEvent(alertId);
  await cleaner.sql`UPDATE outbox_events SET expires_at = now() - interval '1 hour' WHERE id = ${event.id}`;
  await failDiscards();
  await drainOutbox(app);
  await restoreDatabase();
  return event.id;
}

/** Reforço da etapa 1 vai para DEAD e o finalizador falha. */
async function deadWithFailedFinalizer(alertId: string): Promise<string> {
  await schedulerAt(31);
  const event = await escalationEvent(alertId);
  await cleaner.sql`UPDATE outbox_events SET max_attempts = 1 WHERE id = ${event.id}`;
  push.failNext();
  await failDiscards();
  await app.outboxWorker.runOnce();
  await restoreDatabase();
  expect((await escalationEvent(alertId)).status).toBe("DEAD");
  return event.id;
}

async function counter(
  metric: { get: () => Promise<{ values: Array<{ labels: object; value: number }> }> },
  label: string,
): Promise<number> {
  const { values } = await metric.get();
  return values
    .filter((v) => Object.values(v.labels).includes(label))
    .reduce((sum, v) => sum + v.value, 0);
}

const reconcile = () => app.sosEscalationReconciler.runOnce();

// ------------------------------------------------------------------
// 1–4: o problema original e a recuperação
// ------------------------------------------------------------------

describe("Reprodução e correção (issue #62)", () => {
  it("1. reforço EXPIRADO com falha no finalizador: a reconciliação grava o descarte e avisa", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);

    // O problema: etapa sem desfecho, tela em "na fila", sem realtime.
    expect(await stepState(alertId)).toMatchObject({ dispatched: false, discarded: false });
    expect((await escalationView(alertId)).status).toBe("REINFORCEMENT_QUEUED");
    const realtimeBefore = await realtimeCount(alertId);
    const deliveryBefore = await counter(sosEscalationDeliveryTotal, "expired");
    const reconciledBefore = await counter(sosEscalationReconciledTotal, "expired");

    await pastGrace();
    expect(await reconcile()).toBe(1);

    expect(await stepState(alertId)).toEqual({
      status: "REQUESTED",
      dispatched: false,
      discarded: true,
    });
    const view = await escalationView(alertId);
    expect(view).toMatchObject({ reinforcementsQueued: 0, reinforcementsDispatched: 0 });
    expect(view.status).toBe("WAITING_CONFIRMATION");
    expect(await realtimeCount(alertId)).toBe(realtimeBefore + 1);
    expect(await counter(sosEscalationDeliveryTotal, "expired")).toBe(deliveryBefore + 1);
    expect(await counter(sosEscalationReconciledTotal, "expired")).toBe(reconciledBefore + 1);

    // 19/20. O aviso sai pelo worker (realtime) e nenhum push é reenviado.
    await drainOutbox(app);
    const realtime = (await outboxRows(cleaner.sql, "REALTIME_ALERT_ESCALATION_UPDATED")).filter(
      (r) => (r.payload as { alertId?: string }).alertId === alertId,
    );
    expect(realtime.every((r) => r.status === "PROCESSED")).toBe(true);
    // 22. Payload idêntico ao dos outros avisos (app 0.1.0 (6) já o entende).
    expect(realtime.at(-1)!.payload).toMatchObject({ alertId, groupId });
    expect(reinforcementPushes()).toEqual([]);
  });

  it("2. reforço DEAD com falha no finalizador: descartado com motivo 'dead'", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();
    await deadWithFailedFinalizer(alertId);
    expect(await stepState(alertId)).toMatchObject({ discarded: false });
    const before = await counter(sosEscalationReconciledTotal, "dead");

    await pastGrace();
    expect(await reconcile()).toBe(1);
    expect(await stepState(alertId)).toMatchObject({ dispatched: false, discarded: true });
    expect(await counter(sosEscalationReconciledTotal, "dead")).toBe(before + 1);
    await drainOutbox(app);
    expect(reinforcementPushes()).toEqual([]);
  });

  it("3. banco indisponível durante a reconciliação: falha o ciclo, o próximo corrige", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    await pastGrace();
    const failuresBefore = await counter(schedulerFailuresTotal, "sos_escalation_reconciliation");

    await failDiscards();
    await expect(reconcile()).rejects.toThrow();
    expect(await stepState(alertId)).toMatchObject({ discarded: false });
    expect(await counter(schedulerFailuresTotal, "sos_escalation_reconciliation")).toBe(
      failuresBefore + 1,
    );

    await restoreDatabase();
    expect(await reconcile()).toBe(1);
    expect(await stepState(alertId)).toMatchObject({ discarded: true });
  });

  it("4. recuperação depois de reiniciar a API (estado vive no banco)", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    await pastGrace();

    const restarted = await createTestApp({ pushProvider: push });
    try {
      expect(await restarted.sosEscalationReconciler.runOnce()).toBe(1);
    } finally {
      await restarted.close();
    }
    expect(await stepState(alertId)).toMatchObject({ discarded: true });
  });
});

// ------------------------------------------------------------------
// 5–8, 13: concorrência, lotes e idempotência
// ------------------------------------------------------------------

describe("Concorrência e lotes", () => {
  it("5. duas instâncias concorrentes: um único descarte, um único aviso, uma métrica", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    await pastGrace();
    const realtimeBefore = await realtimeCount(alertId);
    const before = await counter(sosEscalationReconciledTotal, "expired");
    // Instâncias distintas (chamadas na MESMA instância compartilham a execução).
    const second = new EscalationReconciler({ db: app.db, log: app.log });
    const third = new EscalationReconciler({ db: app.db, log: app.log });

    const [a, b, c] = await Promise.all([reconcile(), second.runOnce(), third.runOnce()]);
    expect(a + b + c).toBe(1);
    expect(await realtimeCount(alertId)).toBe(realtimeBefore + 1);
    expect(await counter(sosEscalationReconciledTotal, "expired")).toBe(before + 1);
  });

  it("6. worker (finalizador) e reconciliação ao mesmo tempo: um só efeito", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    const eventId = await expiredWithFailedFinalizer(alertId);
    await pastGrace();
    const [event] = await cleaner.sql<OutboxEvent[]>`
      SELECT id, event_type AS "eventType", payload FROM outbox_events WHERE id = ${eventId}`;
    const realtimeBefore = await realtimeCount(alertId);
    const deliveryBefore = await counter(sosEscalationDeliveryTotal, "expired");

    const deps = {
      db: app.db,
      pushProvider: push,
      emailProvider: app.emailProvider,
      realtime: app.realtime,
      log: app.log,
      appSiteUrl: "https://safecircle.invalid",
    };
    await Promise.all([finalizeUndeliveredOutboxEvent(deps, event!, "expired"), reconcile()]);

    expect(await stepState(alertId)).toMatchObject({ discarded: true });
    expect(await realtimeCount(alertId)).toBe(realtimeBefore + 1);
    expect(await counter(sosEscalationDeliveryTotal, "expired")).toBe(deliveryBefore + 1);
  });

  it("7. vários lotes por execução, limite por execução e sem starvation", async () => {
    // Seis alertas (um por pessoa no mesmo grupo), todos inconsistentes.
    const people = [creator];
    for (let i = 0; i < 5; i += 1) {
      const person = await registerUser(app, { name: `Pessoa ${i}` });
      await addMember(app, creator, groupId, person);
      people.push(person);
    }
    const alertIds: string[] = [];
    for (const person of people) alertIds.push(await createSos(person));
    await drainOutbox(app);
    await schedulerAt(31);
    await cleaner.sql`UPDATE outbox_events SET expires_at = now() - interval '1 hour'
                       WHERE event_type = 'PUSH_ALERT_ESCALATION'`;
    await failDiscards();
    await drainOutbox(app);
    await restoreDatabase();
    await pastGrace();

    // Lote de 1: no máximo 5 lotes por execução; o 6º fica para a próxima.
    const small = new EscalationReconciler({ db: app.db, log: app.log, batchSize: 1 });
    expect(await small.runOnce()).toBe(5);
    expect(await small.runOnce()).toBe(1);
    for (const id of alertIds) expect(await stepState(id)).toMatchObject({ discarded: true });
  });

  it("8. reexecução idempotente: nada muda, nenhum aviso novo", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    await pastGrace();
    expect(await reconcile()).toBe(1);
    const realtime = await realtimeCount(alertId);
    expect(await reconcile()).toBe(0);
    expect(await reconcile()).toBe(0);
    expect(await realtimeCount(alertId)).toBe(realtime);
  });

  it("13a. reconciliação ANTES do outbox:retry-dead: a etapa não é ressuscitada", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();
    const eventId = await deadWithFailedFinalizer(alertId);
    await pastGrace();
    expect(await reconcile()).toBe(1);
    expect(await retryDeadEvent(app.db, eventId)).toBe(true);
    await drainOutbox(app);
    expect(reinforcementPushes()).toEqual([]);
    expect(await stepState(alertId)).toMatchObject({ dispatched: false, discarded: true });
  });

  it("13b. outbox:retry-dead ANTES da reconciliação: retry legítimo, a reconciliação não compete", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();
    const eventId = await deadWithFailedFinalizer(alertId);
    await pastGrace();
    expect(await retryDeadEvent(app.db, eventId)).toBe(true);
    expect(await reconcile()).toBe(0); // evento voltou a PENDING: não está encerrado
    await drainOutbox(app);
    // Etapa vigente de alerta ativo sem confirmação: o operador reprocessou,
    // o handler revalidou tudo e o reforço sai uma vez.
    expect(reinforcementPushes()).toHaveLength(1);
    expect(await stepState(alertId)).toMatchObject({ dispatched: true, discarded: false });
  });

  it("13c. retry-dead e reconciliação concorrentes: nunca os dois desfechos nem reenvio duplo", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();
    const eventId = await deadWithFailedFinalizer(alertId);
    await pastGrace();
    await Promise.all([retryDeadEvent(app.db, eventId), reconcile()]);
    await drainOutbox(app);
    const state = await stepState(alertId);
    expect(state.dispatched && state.discarded).toBe(false);
    expect(state.dispatched || state.discarded).toBe(true);
    expect(reinforcementPushes().length).toBe(state.dispatched ? 1 : 0);
  });
});

// ------------------------------------------------------------------
// 9–12, 21: o que a reconciliação NÃO toca
// ------------------------------------------------------------------

describe("Preservação do que é legítimo", () => {
  it("9. etapa já repassada ao provedor: intocada", async () => {
    const alertId = await createSos();
    await schedulerAt(31);
    await drainOutbox(app);
    await pastGrace();
    expect(await reconcile()).toBe(0);
    expect(await stepState(alertId)).toMatchObject({ dispatched: true, discarded: false });
  });

  it("10 e 21. já descartada pelo worker: intocada e métricas sem contagem dupla", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await schedulerAt(31);
    const event = await escalationEvent(alertId);
    await cleaner.sql`UPDATE outbox_events SET expires_at = now() - interval '1 hour' WHERE id = ${event.id}`;
    const deliveryBefore = await counter(sosEscalationDeliveryTotal, "expired");
    const reconciledBefore = await counter(sosEscalationReconciledTotal, "expired");
    await drainOutbox(app); // caminho normal: o worker grava o descarte
    const realtime = await realtimeCount(alertId);
    await pastGrace();

    expect(await reconcile()).toBe(0);
    expect(await realtimeCount(alertId)).toBe(realtime);
    expect(await counter(sosEscalationDeliveryTotal, "expired")).toBe(deliveryBefore + 1);
    expect(await counter(sosEscalationReconciledTotal, "expired")).toBe(reconciledBefore);
  });

  it("11. retry legítimo ainda pendente: intocado, e o reforço sai na volta do provedor", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    push.reset();
    await schedulerAt(31);
    push.failNext();
    await app.outboxWorker.runOnce();
    expect((await escalationEvent(alertId)).status).toBe("PENDING");
    await pastGrace();
    expect(await reconcile()).toBe(0);
    await makeClaimable(cleaner.sql, (await escalationEvent(alertId)).id);
    await drainOutbox(app);
    expect(reinforcementPushes()).toHaveLength(1);
    expect(await stepState(alertId)).toMatchObject({ dispatched: true });
  });

  it("12. evento em processamento com lease válido (mesmo já vencido): intocado", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await schedulerAt(31);
    const event = await escalationEvent(alertId);
    await cleaner.sql`
      UPDATE outbox_events
         SET status = 'PROCESSING', locked_at = now(), locked_by = 'outro-worker',
             expires_at = now() - interval '1 hour'
       WHERE id = ${event.id}`;
    expect(await reconcile()).toBe(0);
    expect(await stepState(alertId)).toMatchObject({ dispatched: false, discarded: false });
  });

  it("dentro da carência: o caminho normal do worker tem prioridade", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    expect(await reconcile()).toBe(0); // encerrado agora há pouco
    await pastGrace();
    expect(await reconcile()).toBe(1);
  });

  it("evento apagado pela retenção não prova nada: etapa intocada, aparece no gauge", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    const eventId = await expiredWithFailedFinalizer(alertId);
    await cleaner.sql`DELETE FROM outbox_events WHERE id = ${eventId}`;
    await cleaner.sql`
      UPDATE alert_escalation_steps SET processed_at = now() - interval '1 hour'
       WHERE alert_id = ${alertId} AND step = 1`;
    expect(await reconcile()).toBe(0);
    expect(await stepState(alertId)).toMatchObject({ discarded: false });
    expect((await sosEscalationUnreconciledSteps.get()).values[0]?.value).toBe(1);
  });

  it("payload com etapa inválida não quebra a consulta nem casa com etapa alguma", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    const eventId = await expiredWithFailedFinalizer(alertId);
    await cleaner.sql`
      UPDATE outbox_events SET payload = jsonb_set(payload, '{escalationStep}', '"x"')
       WHERE id = ${eventId}`;
    await pastGrace();
    expect(await reconcile()).toBe(0);
    await cleaner.sql`
      UPDATE outbox_events SET payload = jsonb_set(payload, '{escalationStep}', '1')
       WHERE id = ${eventId}`;
    expect(await reconcile()).toBe(1);
  });
});

// ------------------------------------------------------------------
// 14–18: estados do alerta e a flag
// ------------------------------------------------------------------

describe("Estado do alerta e flag", () => {
  it("14. alerta encerrado: regulariza a etapa sem enviar nada; tela mostra encerrado", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    await app.inject({
      method: "POST",
      url: `/alerts/${alertId}/cancel`,
      headers: authHeaders(creator),
    });
    await pastGrace();
    expect(await reconcile()).toBe(1);
    await drainOutbox(app);
    expect(reinforcementPushes()).toEqual([]);
    expect((await escalationView(alertId, creator)).status).toBe("CLOSED");
  });

  it("15. confirmado por outro membro: regulariza; a confirmação humana continua valendo", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    const ack = await app.inject({
      method: "PUT",
      url: `/alerts/${alertId}/acknowledgement`,
      headers: authHeaders(member),
      payload: { type: "GOING_TO_HELP" },
    });
    expect(ack.statusCode).toBe(200);
    await pastGrace();
    expect(await reconcile()).toBe(1);
    await drainOutbox(app);
    expect(reinforcementPushes()).toEqual([]);
    const view = await escalationView(alertId);
    expect(view.status).toBe("CONFIRMED");
    expect(view.confirmation.user.id).toBe(member.userId);
  });

  it("16. etapa superada por reforço mais recente: só a antiga é descartada", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    await schedulerAt(61);
    await drainOutbox(app); // etapa 2 repassada normalmente
    await pastGrace();
    expect(await reconcile()).toBe(1);
    expect(await stepState(alertId, 1)).toMatchObject({ discarded: true, dispatched: false });
    expect(await stepState(alertId, 2)).toMatchObject({ discarded: false, dispatched: true });
    expect(reinforcementPushes().map((m) => m.title)).toEqual([ESCALATION_MESSAGES[2].title]);
  });

  it("17. flag desligada: a regularização acontece mesmo assim, sem envio", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    app.sosEscalation.enabled = false;
    await pastGrace();
    expect(await reconcile()).toBe(1);
    await drainOutbox(app);
    expect(reinforcementPushes()).toEqual([]);
    expect(await stepState(alertId)).toMatchObject({ discarded: true });
  });

  it("18. reativar a flag não recria etapas encerradas nem reinicia contagens", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    await expiredWithFailedFinalizer(alertId);
    app.sosEscalation.enabled = false;
    await schedulerAt(40); // desligado: encerra as etapas futuras
    await pastGrace();
    expect(await reconcile()).toBe(1);
    app.sosEscalation.enabled = true; // reativação (também no meio do ciclo)
    expect(await reconcile()).toBe(0);
    await schedulerAt(61);
    await schedulerAt(121);
    await drainOutbox(app);
    expect(reinforcementPushes()).toEqual([]);
    expect(await stepState(alertId, 1)).toMatchObject({ status: "REQUESTED", discarded: true });
    expect((await stepState(alertId, 2)).status).toBe("STOPPED_DISABLED");
    expect((await stepState(alertId, 3)).status).toBe("STOPPED_DISABLED");
  });
});
