import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { drainOutbox, outboxRows } from "./helpers/outbox.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { createAlert, postAlert } from "./helpers/alerts.js";
import { registerActiveDevice } from "./helpers/push.js";
import { connectRealtime, startRealtimeServer } from "./helpers/realtime.js";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import { registry as metricsRegistry } from "../src/observability/metrics.js";

/**
 * Issue #82 (ADR 0024): o SOS nasce com ou sem destinatários, e quem pediu
 * ajuda fica sabendo se o grupo pôde ser avisado. "Encaminhado" nunca é
 * "entregue": só quer dizer que o serviço de push aceitou.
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

async function statusRow(alertId: string) {
  const [row] = await cleaner.sql<{ status: string; eligible_members: number }[]>`
    SELECT status, eligible_members FROM alert_notification_statuses WHERE alert_id = ${alertId}
  `;
  return row ?? null;
}

async function getAlert(user: TestUser, alertId: string) {
  return app.inject({ method: "GET", url: `/alerts/${alertId}`, headers: authHeaders(user) });
}

async function getGroup(user: TestUser, groupId: string) {
  const res = await app.inject({
    method: "GET",
    url: `/groups/${groupId}`,
    headers: authHeaders(user),
  });
  expect(res.statusCode).toBe(200);
  return res.json() as { notificationReadiness: string };
}

async function metricValue(name: string, labels: Record<string, string>): Promise<number> {
  const metric = (await metricsRegistry.getMetricsAsJSON()).find((m) => m.name === name);
  const value = (metric?.values ?? []).find((v) =>
    Object.entries(labels).every(([k, l]) => v.labels[k] === l),
  );
  return Number(value?.value ?? 0);
}

describe("SOS sem ninguém apto a receber push", () => {
  it("grupo só com quem pediu ajuda: 201, alerta ativo, NO_ELIGIBLE_RECIPIENTS", async () => {
    const owner = await registerUser(app);
    await registerActiveDevice(app, owner);
    const groupId = await createGroup(app, owner, "Sozinha");
    await drainOutbox(app);

    const res = await postAlert(app, owner, { groupId });
    expect(res.statusCode).toBe(201);
    // Na resposta da criação, ainda na fila.
    expect(res.json().notificationStatus).toBe("PENDING");
    expect(res.json().status).toBe("ACTIVE");

    await drainOutbox(app);
    const alert = (await getAlert(owner, res.json().id)).json();
    expect(alert.status).toBe("ACTIVE");
    expect(alert.notificationStatus).toBe("NO_ELIGIBLE_RECIPIENTS");
    expect(await statusRow(alert.id)).toEqual({
      status: "NO_ELIGIBLE_RECIPIENTS",
      eligible_members: 0,
    });
    expect(push.messages).toHaveLength(0);
  });

  it("membro sem aparelho, ou só com aparelhos inativos: NO_ELIGIBLE_RECIPIENTS", async () => {
    const owner = await registerUser(app);
    const semAparelho = await registerUser(app);
    const inativo = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, semAparelho);
    await addMember(app, owner, groupId, inativo);
    const device = await registerActiveDevice(app, inativo);
    await cleaner.sql`UPDATE push_devices SET is_active = false WHERE id = ${device.id}`;
    await drainOutbox(app);

    const alert = await createAlert(app, owner, groupId);
    await drainOutbox(app);
    expect((await getAlert(owner, alert.id)).json().notificationStatus).toBe(
      "NO_ELIGIBLE_RECIPIENTS",
    );
    expect(push.messages).toHaveLength(0);
  });

  it("todos os tokens recusados como inválidos: NO_ELIGIBLE_RECIPIENTS, nunca FORWARDED", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    const a = await registerActiveDevice(app, member);
    const b = await registerActiveDevice(app, member);
    push.setResult(a.token, "invalidToken", "DeviceNotRegistered");
    push.setResult(b.token, "invalidToken", "DeviceNotRegistered");
    await drainOutbox(app);

    const alert = await createAlert(app, owner, groupId);
    await drainOutbox(app);
    expect(await statusRow(alert.id)).toEqual({
      status: "NO_ELIGIBLE_RECIPIENTS",
      eligible_members: 0,
    });
  });
});

describe("SOS encaminhado", () => {
  it("quatro aparelhos de uma pessoa contam como UM destinatário: FORWARDED", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    for (let i = 0; i < 4; i += 1) await registerActiveDevice(app, member);
    await drainOutbox(app);

    const alert = await createAlert(app, owner, groupId);
    await drainOutbox(app);
    expect(push.messages).toHaveLength(4);
    expect(await statusRow(alert.id)).toEqual({ status: "FORWARDED", eligible_members: 1 });
  });

  it("reprocessar o evento depois do envio (reinício do processo) não regride o estado", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await registerActiveDevice(app, member);
    await drainOutbox(app);

    const alert = await createAlert(app, owner, groupId);
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("FORWARDED");

    // O processo caiu antes de marcar o evento: ele volta para a fila.
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED");
    await cleaner.sql`
      UPDATE outbox_events SET status = 'PENDING', processed_at = NULL,
             available_at = now() - interval '1 second'
       WHERE id = ${event!.id}
    `;
    await drainOutbox(app);
    // Quem já recebeu não recebe de novo (ADR 0023) e o estado continua.
    expect(push.messages).toHaveLength(1);
    expect((await statusRow(alert.id))?.status).toBe("FORWARDED");
  });
});

describe("SOS com tentativas esgotadas", () => {
  it("provedor fora até o fim: FAILED, e o alerta continua ativo", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await registerActiveDevice(app, member);
    await drainOutbox(app);

    const alert = await createAlert(app, owner, groupId);
    // Última tentativa: a falha transitória leva o evento para DEAD.
    await cleaner.sql`
      UPDATE outbox_events SET max_attempts = 1 WHERE event_type = 'PUSH_ALERT_CREATED'
    `;
    push.failNext();
    await drainOutbox(app);

    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED");
    expect(event?.status).toBe("DEAD");
    const view = (await getAlert(owner, alert.id)).json();
    expect(view.status).toBe("ACTIVE");
    expect(view.notificationStatus).toBe("FAILED");
  });

  it("falha transitória com nova tentativa: fica PENDING até ser aceito", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await registerActiveDevice(app, member);
    await drainOutbox(app);

    const alert = await createAlert(app, owner, groupId);
    push.failNext();
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("PENDING");

    await cleaner.sql`UPDATE outbox_events SET available_at = now() - interval '1 second'
                       WHERE event_type = 'PUSH_ALERT_CREATED'`;
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("FORWARDED");
  });

  it("FORWARDED nunca regride para FAILED quando o evento esgota depois de um aceite parcial", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const other = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await addMember(app, owner, groupId, other);
    await registerActiveDevice(app, member);
    const flaky = await registerActiveDevice(app, other);
    push.setResult(flaky.token, "failed", "MessageRateExceeded");
    await drainOutbox(app);

    const alert = await createAlert(app, owner, groupId);
    await cleaner.sql`
      UPDATE outbox_events SET max_attempts = 1 WHERE event_type = 'PUSH_ALERT_CREATED'
    `;
    await drainOutbox(app);
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED");
    expect(event?.status).toBe("DEAD");
    expect((await statusRow(alert.id))?.status).toBe("FORWARDED");
  });
});

describe("Recuperação após queda do worker (aceite já persistido)", () => {
  async function setup() {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    const device = await registerActiveDevice(app, member);
    await drainOutbox(app);
    const alert = await createAlert(app, owner, groupId);
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED");
    return { alert, event: event!, device };
  }

  it("aceite já persistido antes da queda: FORWARDED, não FAILED", async () => {
    const { alert, event, device } = await setup();
    // O worker gravou o aceite da Expo e caiu antes de gravar FORWARDED.
    await cleaner.sql`
      INSERT INTO push_deliveries (outbox_event_id, push_device_id, token_fingerprint, message_type, accepted_at)
      VALUES (${event.id}, ${device.id}, 'fp-teste', 'ALERT_CREATED', now())
    `;
    await cleaner.sql`UPDATE outbox_events SET expires_at = now() - interval '1 second' WHERE id = ${event.id}`;
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    expect((await statusRow(alert.id))?.status).toBe("FORWARDED");
  });

  it("nova tentativa sem destinatários, mas com aceite anterior: FORWARDED", async () => {
    const { alert, event, device } = await setup();
    await cleaner.sql`
      INSERT INTO push_deliveries (outbox_event_id, push_device_id, token_fingerprint, message_type, accepted_at)
      VALUES (${event.id}, ${device.id}, 'fp-teste', 'ALERT_CREATED', now())
    `;
    // O último aparelho saiu antes da recuperação: zero destinatários agora.
    await cleaner.sql`UPDATE push_devices SET is_active = false WHERE id = ${device.id}`;
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    expect((await statusRow(alert.id))?.status).toBe("FORWARDED");
  });

  it("expirado sem nenhum aceite: FAILED", async () => {
    const { alert, event } = await setup();
    await cleaner.sql`UPDATE outbox_events SET expires_at = now() - interval '1 second' WHERE id = ${event.id}`;
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    expect((await statusRow(alert.id))?.status).toBe("FAILED");
  });
});

describe("Envio interrompido sem aceite registrado: incerteza, nunca falsa confirmação", () => {
  async function setup() {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    const device = await registerActiveDevice(app, member);
    await drainOutbox(app);
    const alert = await createAlert(app, owner, groupId);
    const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED");
    return { owner, alert, event: event!, device, groupId };
  }

  /** O worker marcou o envio, a Expo aceitou e o processo caiu antes de registrar. */
  async function simulateCrashMidDispatch(alertId: string) {
    await cleaner.sql`
      UPDATE alert_notification_statuses SET dispatch_started_at = now() WHERE alert_id = ${alertId}
    `;
  }

  async function marker(alertId: string) {
    const [row] = await cleaner.sql<{ dispatch_started_at: Date | null }[]>`
      SELECT dispatch_started_at FROM alert_notification_statuses WHERE alert_id = ${alertId}
    `;
    return row?.dispatch_started_at ?? null;
  }

  it("aparelho removido DURANTE o envio, sem queda: FORWARDED pelo aceite da própria tentativa", async () => {
    const { alert, device } = await setup();
    const original = push.send.bind(push);
    push.send = async (messages) => {
      // A pessoa sai da conta no aparelho enquanto a Expo processa o lote.
      await cleaner.sql`DELETE FROM push_devices WHERE id = ${device.id}`;
      return original(messages);
    };
    try {
      await drainOutbox(app);
    } finally {
      push.send = original;
    }
    const [deliveries] = await cleaner.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM push_deliveries
    `;
    expect(deliveries?.n).toBe(0); // o aceite não pôde ser registrado
    expect((await statusRow(alert.id))?.status).toBe("FORWARDED");
    expect(await marker(alert.id)).toBeNull();
  });

  it("queda no meio do envio e aparelho removido: a nova tentativa sem destinatários dá UNCONFIRMED", async () => {
    const { owner, alert, device } = await setup();
    await simulateCrashMidDispatch(alert.id);
    await cleaner.sql`DELETE FROM push_devices WHERE id = ${device.id}`; // levou o aceite junto
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    expect((await statusRow(alert.id))?.status).toBe("UNCONFIRMED");
    expect((await getAlert(owner, alert.id)).json().notificationStatus).toBe("UNCONFIRMED");
    expect(await marker(alert.id)).toBeNull();
  });

  it("queda no meio do envio e evento expirado sem aceite registrado: UNCONFIRMED, não FAILED", async () => {
    const { alert, event } = await setup();
    await simulateCrashMidDispatch(alert.id);
    await cleaner.sql`UPDATE outbox_events SET expires_at = now() - interval '1 second' WHERE id = ${event.id}`;
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("UNCONFIRMED");
  });

  it("queda no meio do envio e tokens agora recusados: UNCONFIRMED, não NO_ELIGIBLE_RECIPIENTS", async () => {
    const { alert, device } = await setup();
    await simulateCrashMidDispatch(alert.id);
    push.setResult(device.token, "invalidToken", "DeviceNotRegistered");
    await drainOutbox(app);
    expect(push.messages).toHaveLength(1);
    expect((await statusRow(alert.id))?.status).toBe("UNCONFIRMED");
  });

  it("queda no meio do envio e nova tentativa aceita: FORWARDED", async () => {
    const { alert } = await setup();
    await simulateCrashMidDispatch(alert.id);
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("FORWARDED");
    expect(await marker(alert.id)).toBeNull();
  });

  it("UNCONFIRMED nunca vira FAILED nem NO_ELIGIBLE_RECIPIENTS; só FORWARDED o substitui", async () => {
    const { alert, event, device } = await setup();
    await simulateCrashMidDispatch(alert.id);
    push.setResult(device.token, "invalidToken", "DeviceNotRegistered");
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("UNCONFIRMED");

    // O mesmo evento esgota depois (ex.: reprocessado e expirado).
    await cleaner.sql`UPDATE outbox_events SET status = 'PENDING', available_at = now(), expires_at = now() - interval '1 second' WHERE id = ${event.id}`;
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("UNCONFIRMED");
  });

  it("falha transitória SEM queda: o desfecho é conhecido, o marcador sai e o estado fica PENDING", async () => {
    const { alert } = await setup();
    push.failNext();
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("PENDING");
    expect(await marker(alert.id)).toBeNull();
  });

  it("SOS sem ninguém, sem queda anterior: continua NO_ELIGIBLE_RECIPIENTS (sem falsa incerteza)", async () => {
    const owner = await registerUser(app);
    const groupId = await createGroup(app, owner, "Sozinha");
    await drainOutbox(app);
    const alert = await createAlert(app, owner, groupId);
    await drainOutbox(app);
    expect((await statusRow(alert.id))?.status).toBe("NO_ELIGIBLE_RECIPIENTS");
    expect(await marker(alert.id)).toBeNull();
  });
});

describe("Falha ao gravar o estado não afeta o SOS", () => {
  it("sem a tabela de estado, o SOS é criado, o push sai e o evento é processado", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await registerActiveDevice(app, member);
    await drainOutbox(app);

    await cleaner.sql`ALTER TABLE alert_notification_statuses RENAME TO alert_notification_statuses_off`;
    try {
      const res = await postAlert(app, owner, { groupId });
      expect(res.statusCode).toBe(201);
      const alertId = res.json().id as string;
      const [alert] = await cleaner.sql<{ status: string }[]>`
        SELECT status FROM emergency_alerts WHERE id = ${alertId}
      `;
      expect(alert?.status).toBe("ACTIVE");
      await drainOutbox(app);
      expect(push.messages).toHaveLength(1);
      const [event] = await outboxRows(cleaner.sql, "PUSH_ALERT_CREATED");
      expect(event?.status).toBe("PROCESSED");
    } finally {
      await cleaner.sql`ALTER TABLE alert_notification_statuses_off RENAME TO alert_notification_statuses`;
    }
  });
});

describe("Quem vê o estado", () => {
  it("só quem criou o alerta; membros recebem null e estranhos não veem o alerta", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const stranger = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await drainOutbox(app);

    const alert = await createAlert(app, owner, groupId);
    await drainOutbox(app);
    expect((await getAlert(owner, alert.id)).json().notificationStatus).toBe(
      "NO_ELIGIBLE_RECIPIENTS",
    );
    const asMember = await getAlert(member, alert.id);
    expect(asMember.statusCode).toBe(200);
    expect(asMember.json().notificationStatus).toBeNull();
    const list = await app.inject({ method: "GET", url: "/alerts", headers: authHeaders(member) });
    expect(list.json()[0].notificationStatus).toBeNull();
    expect((await getAlert(stranger, alert.id)).statusCode).toBe(404);
  });

  it("alerta anterior ao recurso (sem linha): null, sem quebrar a resposta", async () => {
    const owner = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    const alert = await createAlert(app, owner, groupId);
    await cleaner.sql`DELETE FROM alert_notification_statuses WHERE alert_id = ${alert.id}`;
    const view = (await getAlert(owner, alert.id)).json();
    expect(view.notificationStatus).toBeNull();
    expect(view).toMatchObject({ id: alert.id, status: "ACTIVE", groupId });
  });

  it("realtime: só quem criou recebe a mudança, e só com o ID do alerta", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await drainOutbox(app);

    const wsUrl = await startRealtimeServer(app);
    const ownerSocket = await connectRealtime(wsUrl, owner.accessToken);
    const memberSocket = await connectRealtime(wsUrl, member.accessToken);
    try {
      const alert = await createAlert(app, owner, groupId);
      await drainOutbox(app);
      const event = await ownerSocket.waitForEvent(
        (e) => e.type === "ALERT_NOTIFICATION_STATUS_CHANGED",
      );
      expect(event.data).toEqual({ alertId: alert.id });
      await memberSocket.expectNoEvent((e) => e.type === "ALERT_NOTIFICATION_STATUS_CHANGED");
    } finally {
      await ownerSocket.close();
      await memberSocket.close();
    }
  });
});

describe("Prontidão do grupo (antes da emergência)", () => {
  it("NONE, SOME e ALL contam pessoas (não aparelhos) e excluem quem consulta", async () => {
    const owner = await registerUser(app);
    const a = await registerUser(app);
    const b = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    expect((await getGroup(owner, groupId)).notificationReadiness).toBe("NONE");

    await addMember(app, owner, groupId, a);
    await addMember(app, owner, groupId, b);
    // O aparelho de quem consulta não conta.
    await registerActiveDevice(app, owner);
    expect((await getGroup(owner, groupId)).notificationReadiness).toBe("NONE");

    await registerActiveDevice(app, a);
    await registerActiveDevice(app, a);
    expect((await getGroup(owner, groupId)).notificationReadiness).toBe("SOME");

    await registerActiveDevice(app, b);
    expect((await getGroup(owner, groupId)).notificationReadiness).toBe("ALL");
    // Visão de A: dono e B têm aparelho.
    expect((await getGroup(a, groupId)).notificationReadiness).toBe("ALL");

    const list = await app.inject({ method: "GET", url: "/groups", headers: authHeaders(owner) });
    expect(list.json()[0].notificationReadiness).toBe("ALL");
  });

  it("aparelho desativado (recibo de token inválido) muda a prontidão", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Dupla");
    await addMember(app, owner, groupId, member);
    const device = await registerActiveDevice(app, member);
    expect((await getGroup(owner, groupId)).notificationReadiness).toBe("ALL");
    await cleaner.sql`UPDATE push_devices SET is_active = false WHERE id = ${device.id}`;
    expect((await getGroup(owner, groupId)).notificationReadiness).toBe("NONE");
  });

  it("a resposta só traz o agregado, nunca quem está sem notificações", async () => {
    const owner = await registerUser(app);
    const member = await registerUser(app);
    const groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    const body = JSON.stringify(await getGroup(owner, groupId));
    expect(body).not.toContain(member.userId);
    expect(body).not.toContain(member.email);
  });
});

describe("Métricas", () => {
  it("conta mudanças de estado do SOS e avisos sem destinatário", async () => {
    const owner = await registerUser(app);
    const groupId = await createGroup(app, owner, "Sozinha");
    await drainOutbox(app);

    const before = await metricValue("safecircle_sos_notification_status_total", {
      status: "NO_ELIGIBLE_RECIPIENTS",
    });
    await createAlert(app, owner, groupId);
    await drainOutbox(app);
    expect(
      await metricValue("safecircle_sos_notification_status_total", {
        status: "NO_ELIGIBLE_RECIPIENTS",
      }),
    ).toBe(before + 1);
  });
});
