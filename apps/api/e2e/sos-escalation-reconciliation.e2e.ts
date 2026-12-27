import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  E2eClient,
  connectWs,
  e2eDatabaseUrl,
  ensureDatabase,
  resetDatabase,
  sleep,
  startApi,
  uniqueEmail,
  waitUntil,
  type ApiProcess,
} from "./harness.js";

/**
 * E2E — Reconciliação do escalonamento de SOS (issue #62), contra o processo
 * REAL da API (scheduler, worker da outbox e reconciliação em background) e um
 * PostgreSQL descartável próprio.
 *
 * Falhas simuladas no BANCO, sem tocar no código da API:
 * - o push de reforço nasce já vencido (trigger no INSERT da outbox), então o
 *   worker o expira e chama o finalizador;
 * - enquanto a "queda" dura, o banco recusa gravar `discarded_at` — o
 *   finalizador falha, como numa indisponibilidade real.
 * Depois o banco volta e a reconciliação (a cada 1 s, carência de 30 s)
 * regulariza a etapa e avisa o app por WebSocket, sem reenviar nada.
 */
const databaseUrl = e2eDatabaseUrl("safecircle_e2e_escalation_reconcile");
const PORT = Number(process.env.E2E_ESCALATION_RECONCILE_PORT ?? 3460);
const ENV = {
  SOS_ESCALATION_ENABLED: "true",
  // Só a 1ª etapa vence durante o teste.
  SOS_ESCALATION_STEPS_SECONDS: "2,1800,3600",
  SOS_ESCALATION_POLL_INTERVAL_MS: "1000",
  SOS_ESCALATION_RECONCILE_INTERVAL_MS: "1000",
};
let sql: postgres.Sql;
let running: ApiProcess | null = null;
let api: E2eClient;

beforeAll(async () => {
  await ensureDatabase(databaseUrl);
  await resetDatabase(databaseUrl);
  sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  running = await startApi({ port: PORT, databaseUrl, env: ENV });
  api = new E2eClient(running.url);
});
afterAll(async () => {
  await running?.stop();
  await sql`DROP TRIGGER IF EXISTS e2e62_expire_now ON outbox_events`;
  await sql`DROP TRIGGER IF EXISTS e2e62_fail_discard ON alert_escalation_steps`;
  await sql.end({ timeout: 5 });
});

async function simulateOutage(): Promise<void> {
  await sql`
    CREATE OR REPLACE FUNCTION e2e62_expire_now() RETURNS trigger AS $$
    BEGIN
      IF NEW.event_type = 'PUSH_ALERT_ESCALATION' THEN NEW.expires_at := now(); END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`;
  await sql`
    CREATE TRIGGER e2e62_expire_now BEFORE INSERT ON outbox_events
    FOR EACH ROW EXECUTE FUNCTION e2e62_expire_now()`;
  await sql`
    CREATE OR REPLACE FUNCTION e2e62_fail_discard() RETURNS trigger AS $$
    BEGIN
      IF NEW.discarded_at IS NOT NULL AND OLD.discarded_at IS NULL THEN
        RAISE EXCEPTION 'falha simulada do banco (e2e #62)';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`;
  await sql`
    CREATE TRIGGER e2e62_fail_discard BEFORE UPDATE ON alert_escalation_steps
    FOR EACH ROW EXECUTE FUNCTION e2e62_fail_discard()`;
}

async function step1(alertId: string) {
  const [row] = await sql<{ status: string; dispatched: boolean; discarded: boolean }[]>`
    SELECT status::text, dispatched_at IS NOT NULL AS dispatched, discarded_at IS NOT NULL AS discarded
      FROM alert_escalation_steps WHERE alert_id = ${alertId} AND step = 1`;
  return row;
}

describe("E2E reconciliação do escalonamento de SOS", () => {
  it("SOS-ESCALATION-E2E-06: finalizador falha com o banco fora; a reconciliação corrige sozinha", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    await api.call("POST", "/me/push-devices", {
      token: bruno.accessToken,
      body: {
        token: `ExponentPushToken[e2e${randomUUID().replace(/-/g, "")}]`,
        platform: "ANDROID",
        deviceId: randomUUID(),
      },
    });

    await simulateOutage();
    const res = await api.call<{ id: string }>("POST", "/alerts", {
      token: ana.accessToken,
      body: { groupId },
      idempotencyKey: randomUUID(),
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const alertId = res.json.id;

    // O worker expira o reforço e o finalizador falha (banco recusa).
    await waitUntil(
      async () => running!.logs().includes("outbox_finalize_undelivered_failed"),
      20_000,
      200,
    );
    const [pushEvent] = await sql<{ status: string }[]>`
      SELECT status::text FROM outbox_events
       WHERE event_type = 'PUSH_ALERT_ESCALATION' AND aggregate_id = ${alertId}`;
    expect(pushEvent?.status).toBe("PROCESSED"); // expirado
    expect(await step1(alertId)).toMatchObject({ dispatched: false, discarded: false });
    const before = await api.call<{ escalation: { status: string } }>("GET", `/alerts/${alertId}`, {
      token: bruno.accessToken,
    });
    expect(before.json.escalation.status).toBe("REINFORCEMENT_QUEUED"); // o sintoma

    // Banco volta. Ninguém faz nada no app: a tela aberta tem que se atualizar.
    const socket = await connectWs(api.baseUrl, bruno.accessToken);
    await sql`DROP TRIGGER e2e62_fail_discard ON alert_escalation_steps`;

    await waitUntil(async () => (await step1(alertId))?.discarded === true, 60_000, 500);
    const event = await socket.waitFor(
      (e) =>
        e.type === "ALERT_ESCALATION_UPDATED" &&
        (e.data as { alertId: string }).alertId === alertId,
      15_000,
    );
    expect(event.data).toEqual({ alertId, groupId });
    await socket.close();

    const after = await api.call<{
      escalation: {
        status: string;
        reinforcementsQueued: number;
        reinforcementsDispatched: number;
      };
    }>("GET", `/alerts/${alertId}`, { token: bruno.accessToken });
    expect(after.json.escalation).toMatchObject({
      status: "WAITING_CONFIRMATION",
      reinforcementsQueued: 0,
      reinforcementsDispatched: 0,
    });
    expect(running!.logs()).toContain("sos_escalation_reconciled");

    // Nenhum push novo: o único reforço é o expirado, e nenhuma entrega saiu.
    await sleep(2_000);
    const reinforcements = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM outbox_events
       WHERE event_type = 'PUSH_ALERT_ESCALATION' AND aggregate_id = ${alertId}`;
    expect(reinforcements[0]?.count).toBe(1);
    expect(await step1(alertId)).toEqual({
      status: "REQUESTED",
      dispatched: false,
      discarded: true,
    });

    // Métricas: o descarte entra uma vez, pela reconciliação.
    const text = await fetch(`${api.baseUrl}/metrics`).then((r) => r.text());
    expect(text).toMatch(/safecircle_sos_escalation_reconciled_total\{reason="expired"\} 1\b/);
    expect(text).toMatch(/safecircle_sos_escalation_delivery_total\{result="expired"\} 1\b/);
    expect(text).toMatch(/safecircle_sos_escalation_unreconciled_steps 0\b/);

    await sql`DROP TRIGGER e2e62_expire_now ON outbox_events`;
    await api.call("POST", `/alerts/${alertId}/cancel`, { token: ana.accessToken });
  });
});
