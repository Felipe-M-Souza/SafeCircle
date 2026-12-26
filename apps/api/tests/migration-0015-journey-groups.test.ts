import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { hashPassword } from "../src/modules/auth/password.js";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import type { RealtimeEvent } from "../src/infrastructure/realtime/events.js";
import { createTestApp } from "./helpers/app.js";
import { authHeaders, type TestUser } from "./helpers/auth.js";
import { drainOutbox } from "./helpers/outbox.js";
import { registerActiveDevice } from "./helpers/push.js";
import { getJourney, sendJourneyLocation, syntheticJourneyPoint } from "./helpers/journeys.js";
import {
  connectRealtime,
  startRealtimeServer,
  type RealtimeTestClient,
} from "./helpers/realtime.js";
import { getTestDatabaseUrl } from "./helpers/test-db.js";

/**
 * Migration 0015 sobre dados REAIS anteriores a ela (ADR 0021, endurecimento
 * de privacidade). Banco próprio: aplica 0000–0014, grava o estado que a API
 * anterior deixava — inclusive trajetos em andamento de quem já tinha saído
 * (ou sido removido) do grupo, com GPS, status do aparelho e outbox pendentes —
 * e só então aplica a 0015, pelo mesmo caminho do deploy.
 *
 * Regra: uma associação antiga nunca restabelece uma autorização que deixou de
 * existir. Trajeto em andamento sem nenhum grupo autorizado é cancelado
 * (NO_GROUPS), com localização e status do aparelho encerrados na mesma
 * transação; o histórico (linhas, pontos dentro da retenção) é preservado.
 */

const MIGRATIONS = "drizzle";
const PASSWORD = "senhaSegura123";

function databaseUrl(name: string): string {
  const parsed = new URL(getTestDatabaseUrl());
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

const dbName = `${new URL(getTestDatabaseUrl()).pathname.slice(1)}_mig0015`;
const url = databaseUrl(dbName);
let sql: postgres.Sql;
let app: FastifyInstance;
let wsUrl: string;
const push = new FakePushProvider();
const clients: RealtimeTestClient[] = [];

type Name = "ana" | "bia" | "caio" | "fabio" | "gil";
interface Seed {
  users: Record<Name, { id: string; email: string }>;
  F: string;
  T: string;
  /** Ana saiu de F antes da 0015; trajeto ACTIVE em F com GPS e bateria ativos. */
  anaActive: string;
  /** Bia foi removida de F por um administrador; trajeto OVERDUE com outbox pendente. */
  biaOverdue: string;
  /** Caio continua em F: trajeto legítimo, nada muda. */
  caioActive: string;
  /** Histórico de Ana (ex-membro de F), com um ponto ainda dentro da retenção. */
  anaArrived: string;
  /** Histórico de Caio (membro de F). */
  caioCancelled: string;
}
let seed: Seed;
let before: Array<Record<string, unknown>>;

/**
 * 0000–0014: cópia da pasta de migrations sem a 0015 NEM as posteriores no
 * journal. Deixar uma posterior (ex.: 0016) faria o migrator aplicá-la antes e
 * depois pular a 0015 por timestamp.
 */
async function migrateUntil0014(target: postgres.Sql): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mig0014-"));
  try {
    cpSync(MIGRATIONS, dir, { recursive: true });
    const journalPath = join(dir, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    journal.entries = journal.entries.filter((entry) => entry.tag < "0015");
    writeFileSync(journalPath, JSON.stringify(journal));
    await migrate(drizzle(target), { migrationsFolder: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function seedLegacy(): Promise<Seed> {
  const hash = await hashPassword(PASSWORD);
  const names: Name[] = ["ana", "bia", "caio", "fabio", "gil"];
  const users = {} as Seed["users"];
  for (const name of names) {
    const email = `${name}-${randomUUID().slice(0, 8)}@example.com`;
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO users (name, email, password_hash) VALUES (${name}, ${email}, ${hash})
      RETURNING id`;
    users[name] = { id: row!.id, email };
  }
  const [F, T] = await sql<{ id: string }[]>`
    INSERT INTO trusted_groups (name) VALUES ('Família'), ('Trabalho') RETURNING id`;
  // Situação ATUAL das participações: Ana e Bia já não estão em F (a API
  // anterior apaga a linha ao sair ou remover). Ana continua em T — que NUNCA
  // viu o trajeto e não pode ganhá-lo.
  await sql`INSERT INTO group_memberships (group_id, user_id, role) VALUES
    (${F!.id}, ${users.fabio.id}, 'OWNER'),
    (${F!.id}, ${users.caio.id}, 'MEMBER'),
    (${F!.id}, ${users.gil.id}, 'MEMBER'),
    (${T!.id}, ${users.ana.id}, 'OWNER'),
    (${T!.id}, ${users.gil.id}, 'MEMBER')`;
  const journey = async (
    userId: string,
    status: string,
    extra: { arrived?: boolean; cancelled?: boolean; overdue?: boolean; live?: boolean } = {},
  ) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO safe_journeys
        (user_id, group_id, status, destination_label, expected_arrival_at, live_location_enabled,
         arrived_at, cancelled_at, overdue_at, created_at, updated_at)
      VALUES (${userId}, ${F!.id}, ${status}, 'Casa',
        now() + ${extra.overdue ? "-5 minutes" : "30 minutes"}::interval, ${extra.live ?? false},
        ${extra.arrived ? sql`now() - interval '1 day'` : null},
        ${extra.cancelled ? sql`now() - interval '2 days'` : null},
        ${extra.overdue ? sql`now() - interval '5 minutes'` : null},
        now() - interval '3 days', now() - interval '1 hour')
      RETURNING id`;
    return row!.id;
  };
  const anaActive = await journey(users.ana.id, "ACTIVE", { live: true });
  const biaOverdue = await journey(users.bia.id, "OVERDUE", { overdue: true, live: true });
  const caioActive = await journey(users.caio.id, "ACTIVE", { live: true });
  const anaArrived = await journey(users.ana.id, "ARRIVED", { arrived: true, live: true });
  const caioCancelled = await journey(users.caio.id, "CANCELLED", { cancelled: true });

  // GPS ativo (com um ponto) nos três trajetos em andamento.
  for (const [journeyId, userId] of [
    [anaActive, users.ana.id],
    [biaOverdue, users.bia.id],
    [caioActive, users.caio.id],
  ] as const) {
    const [session] = await sql<{ id: string }[]>`
      INSERT INTO journey_location_sessions (journey_id, user_id, status)
      VALUES (${journeyId}, ${userId}, 'ACTIVE') RETURNING id`;
    await sql`INSERT INTO journey_location_updates
      (session_id, journey_id, client_update_id, latitude, longitude, captured_at)
      VALUES (${session!.id}, ${journeyId}, ${randomUUID()}, -23.55, -46.63, now())`;
  }
  // Ponto histórico de Ana (dentro da retenção): fica, mas F não pode mais lê-lo.
  const [old] = await sql<{ id: string }[]>`
    INSERT INTO journey_location_sessions (journey_id, user_id, status, stopped_at)
    VALUES (${anaArrived}, ${users.ana.id}, 'STOPPED', now() - interval '1 day') RETURNING id`;
  await sql`INSERT INTO journey_location_updates
    (session_id, journey_id, client_update_id, latitude, longitude, captured_at, created_at)
    VALUES (${old!.id}, ${anaArrived}, ${randomUUID()}, -23.56, -46.64,
      now() - interval '1 day', now() - interval '1 day')`;

  // Bateria/conectividade ativas: Ana (ex-membro) e Caio (legítimo).
  for (const [journeyId, userId] of [
    [anaActive, users.ana.id],
    [caioActive, users.caio.id],
  ] as const) {
    await sql`INSERT INTO activity_device_status
      (journey_id, user_id, status, battery_level, charging_state, last_sequence,
       sample_captured_at, last_received_at)
      VALUES (${journeyId}, ${userId}, 'ACTIVE', 80, 'CHARGING', 3, now(), now())`;
  }

  // Outbox pendente gravada pela API anterior: atraso de Bia (push + realtime).
  for (const eventType of ["PUSH_JOURNEY_OVERDUE", "REALTIME_JOURNEY_OVERDUE"]) {
    const payload =
      eventType === "PUSH_JOURNEY_OVERDUE"
        ? { version: 1, actorUserId: users.bia.id, groupId: F!.id, resourceId: biaOverdue }
        : { version: 1, journeyId: biaOverdue, groupId: F!.id, userId: users.bia.id };
    await sql`INSERT INTO outbox_events
      (event_type, aggregate_type, aggregate_id, group_id, payload, max_attempts, expires_at)
      VALUES (${eventType}, 'JOURNEY', ${biaOverdue}, ${F!.id}, ${JSON.stringify(payload)}::jsonb, 5,
        now() + interval '1 hour')`;
  }
  return {
    users,
    F: F!.id,
    T: T!.id,
    anaActive,
    biaOverdue,
    caioActive,
    anaArrived,
    caioCancelled,
  };
}

async function login(name: Name): Promise<TestUser> {
  const { id, email } = seed.users[name];
  const res = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { email, password: PASSWORD },
  });
  expect(res.statusCode, res.payload).toBe(200);
  const body = res.json();
  return {
    userId: id,
    email,
    name,
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    password: PASSWORD,
  };
}

interface JourneyRow {
  status: string;
  cancel_reason: string | null;
  cancelled_at: Date | null;
  updated_at: unknown;
  group_id: string;
}
const journeyRow = async (id: string): Promise<JourneyRow> =>
  (
    await sql<JourneyRow[]>`
      SELECT status, cancel_reason, cancelled_at, updated_at, group_id
      FROM safe_journeys WHERE id = ${id}`
  )[0]!;
const groupsOf = async (journeyId: string) =>
  (
    await sql<{ group_id: string }[]>`
      SELECT group_id FROM safe_journey_groups WHERE journey_id = ${journeyId} ORDER BY group_id`
  ).map((row) => row.group_id);
const sessionOf = async (journeyId: string) =>
  (
    await sql<{ status: string; stopped_at: Date | null }[]>`
      SELECT status, stopped_at FROM journey_location_sessions
      WHERE journey_id = ${journeyId} ORDER BY created_at DESC LIMIT 1`
  )[0]!;
const deviceStatusOf = async (journeyId: string) =>
  (
    await sql<Array<{ status: string; stop_reason: string | null; battery_level: number | null }>>`
      SELECT status, stop_reason, battery_level FROM activity_device_status
      WHERE journey_id = ${journeyId}`
  )[0]!;
const pointCount = async (journeyId: string) =>
  (
    await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM journey_location_updates WHERE journey_id = ${journeyId}`
  )[0]!.n;

/** Instruções de DADOS da 0015 (backfill e limpeza), sem DDL. */
function dataStatementsOf0015(): string[] {
  const file = readFileSync(join(MIGRATIONS, "0015_multi_group_journeys.sql"), "utf8");
  return file
    .split("--> statement-breakpoint")
    .map((statement) =>
      statement
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((statement) => /^(INSERT|UPDATE|WITH)\b/i.test(statement));
}

// O banco descartável é recriado no INÍCIO de cada execução e não é apagado no
// fim: DROP DATABASE força um checkpoint, que no fim da suíte completa pode
// passar do limite do hook.
let admin: postgres.Sql;

beforeAll(async () => {
  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) throw new Error(`Nome de banco inválido: ${dbName}`);
  admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => undefined });
  await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE "${dbName}"`);
  sql = postgres(url, { max: 2, onnotice: () => undefined });
  await migrateUntil0014(sql);
  seed = await seedLegacy();
  before = await sql`SELECT * FROM safe_journeys ORDER BY id`;
  // A 0015 de verdade, pelo mesmo caminho do deploy (todas as pendentes).
  await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });

  app = await createTestApp({
    databaseUrl: url,
    pushProvider: push,
    multiGroupJourneys: { enabled: true },
    deviceStatus: { enabled: true },
  });
  wsUrl = await startRealtimeServer(app);
  // Cria o banco e aplica todas as migrations: mais que o limite padrão do hook.
}, 120_000);

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await app?.close();
  await sql?.end({ timeout: 5 });
  await admin?.end({ timeout: 5 });
});

describe("0015 sobre dados anteriores: associação só com participação atual", () => {
  it("ACTIVE de quem saiu do grupo: cancelado NO_GROUPS, sem associação, GPS e bateria encerrados", async () => {
    const row = await journeyRow(seed.anaActive);
    expect(row).toMatchObject({
      status: "CANCELLED",
      cancel_reason: "NO_GROUPS",
      group_id: seed.F,
    });
    expect(row.cancelled_at).not.toBeNull();
    expect(await groupsOf(seed.anaActive)).toEqual([]);
    const session = await sessionOf(seed.anaActive);
    expect(session.status).toBe("STOPPED");
    expect(session.stopped_at).not.toBeNull();
    expect(await deviceStatusOf(seed.anaActive)).toEqual({
      status: "STOPPED",
      stop_reason: "ACCESS_LOST",
      battery_level: null,
    });
  });

  it("nunca acrescenta automaticamente outro grupo em que a pessoa ainda está", async () => {
    expect(await groupsOf(seed.anaActive)).not.toContain(seed.T);
    const [counted] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM safe_journey_groups WHERE group_id = ${seed.T}`;
    expect(counted!.n).toBe(0);
  });

  it("OVERDUE de quem foi removido por um administrador: cancelado NO_GROUPS, GPS encerrado", async () => {
    expect(await journeyRow(seed.biaOverdue)).toMatchObject({
      status: "CANCELLED",
      cancel_reason: "NO_GROUPS",
    });
    expect(await groupsOf(seed.biaOverdue)).toEqual([]);
    expect((await sessionOf(seed.biaOverdue)).status).toBe("STOPPED");
  });

  it("cancelamentos da migration ficam na auditoria, sem dado sensível", async () => {
    const rows = await sql<
      Array<{
        event_type: string;
        target_id: string;
        actor_user_id: string | null;
        metadata: unknown;
      }>
    >`SELECT event_type, target_id, actor_user_id, metadata FROM audit_events
      WHERE target_id IN (${seed.anaActive}, ${seed.biaOverdue}) ORDER BY event_type, target_id`;
    const cancelled = rows.filter((row) => row.event_type === "JOURNEY_CANCELLED");
    expect(cancelled.map((row) => row.target_id).sort()).toEqual(
      [seed.anaActive, seed.biaOverdue].sort(),
    );
    for (const row of cancelled) {
      expect(row.actor_user_id).toBeNull();
      expect(row.metadata).toEqual({ reason: "no_groups", source: "migration" });
    }
  });

  it("trajeto legítimo (dono continua no grupo): nada muda, GPS e bateria seguem", async () => {
    const original = before.find((row) => row.id === seed.caioActive)!;
    const row = await journeyRow(seed.caioActive);
    expect(row).toMatchObject({ status: "ACTIVE", cancel_reason: null });
    expect(String(row.updated_at)).toBe(String(original.updated_at));
    expect(await groupsOf(seed.caioActive)).toEqual([seed.F]);
    expect((await sessionOf(seed.caioActive)).status).toBe("ACTIVE");
    expect(await deviceStatusOf(seed.caioActive)).toMatchObject({
      status: "ACTIVE",
      battery_level: 80,
    });
  });

  it("histórico preservado: nenhuma linha apagada, finalizados intactos, pontos na retenção ficam", async () => {
    const after = await sql`SELECT * FROM safe_journeys ORDER BY id`;
    expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id));
    const touched = new Set([seed.anaActive, seed.biaOverdue]);
    for (const original of before) {
      if (touched.has(original.id as string)) continue;
      const current = after.find((row) => row.id === original.id)!;
      for (const key of Object.keys(original)) {
        expect(String(current[key]), `${original.id as string}.${key}`).toBe(String(original[key]));
      }
      expect(current.cancel_reason).toBeNull();
    }
    // Finalizados mantêm a associação de criação (dado histórico, não apagado).
    expect(await groupsOf(seed.anaArrived)).toEqual([seed.F]);
    expect(await groupsOf(seed.caioCancelled)).toEqual([seed.F]);
    // A migration não apaga pontos (só a retenção, como antes).
    expect(await pointCount(seed.anaActive)).toBe(1);
    expect(await pointCount(seed.anaArrived)).toBe(1);
  });

  it("reexecutar o backfill e a limpeza não duplica nem muda nada", async () => {
    const snapshot = async () =>
      JSON.stringify({
        journeys: await sql`SELECT * FROM safe_journeys ORDER BY id`,
        groups: await sql`SELECT * FROM safe_journey_groups ORDER BY journey_id, group_id`,
        sessions: await sql`SELECT * FROM journey_location_sessions ORDER BY id`,
        device: await sql`SELECT * FROM activity_device_status ORDER BY id`,
        audit: await sql`SELECT count(*)::int AS n FROM audit_events`,
      });
    const first = await snapshot();
    const statements = dataStatementsOf0015();
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) await sql.unsafe(statement);
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
    expect(await snapshot()).toBe(first);
  });

  it("todas as migrations anteriores aplicadas, e a 0015 registrada uma única vez", async () => {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
      entries: unknown[];
    };
    const [counted] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
    expect(counted!.n).toBe(journal.entries.length);
  });
});

describe("0015 sobre dados anteriores: a API depois da migration", () => {
  it("o grupo de que a pessoa saiu não vê trajeto, localização, histórico nem bateria", async () => {
    const fabio = await login("fabio");
    for (const journeyId of [seed.anaActive, seed.biaOverdue, seed.anaArrived]) {
      for (const path of ["", "/live-location", "/live-location/history", "/device-status"]) {
        const res = await app.inject({
          method: "GET",
          url: `/journeys/${journeyId}${path}`,
          headers: authHeaders(fabio),
        });
        expect(res.statusCode, `${journeyId}${path}`).toBe(404);
      }
    }
    const list = await app.inject({
      method: "GET",
      url: `/groups/${seed.F}/journeys`,
      headers: authHeaders(fabio),
    });
    expect(list.statusCode).toBe(200);
    const ids = (list.json() as Array<{ id: string }>).map((journey) => journey.id).sort();
    expect(ids).toEqual([seed.caioActive, seed.caioCancelled].sort());
    // O trajeto legítimo continua visível, com localização.
    expect((await getJourney(app, fabio, seed.caioActive)).statusCode).toBe(200);
    const live = await app.inject({
      method: "GET",
      url: `/journeys/${seed.caioActive}/live-location`,
      headers: authHeaders(fabio),
    });
    expect(live.json()).toMatchObject({ status: "ACTIVE" });
  });

  it("outbox pendente: o atraso de Bia não chega por push nem realtime ao grupo que perdeu o acesso", async () => {
    const fabio = await login("fabio");
    const gil = await login("gil");
    await registerActiveDevice(app, fabio);
    await registerActiveDevice(app, gil);
    const client = await connectRealtime(wsUrl, fabio.accessToken);
    clients.push(client);
    push.reset();
    await drainOutbox(app);
    expect(push.messages).toHaveLength(0);
    await client.expectNoEvent(
      (event: RealtimeEvent) =>
        (event.data as { journeyId?: string }).journeyId === seed.biaOverdue,
    );
  });

  it("app antigo (0.1.0, versionCode 6) ao reconectar: vê o fim, e GPS e bateria são recusados", async () => {
    const ana = await login("ana");
    const own = await getJourney(app, ana, seed.anaActive);
    expect(own.statusCode).toBe(200);
    // Formato de sempre (groupId/groupName); o campo novo é ignorado pelo app antigo.
    expect(own.json()).toMatchObject({
      status: "CANCELLED",
      groupId: seed.F,
      cancellationReason: "NO_GROUPS",
    });
    const sent = await sendJourneyLocation(app, ana, seed.anaActive, syntheticJourneyPoint());
    expect(sent.statusCode).toBe(409);
    // `resync` do app antigo: estado diferente de ACTIVE → para o GPS local.
    const state = await app.inject({
      method: "GET",
      url: `/journeys/${seed.anaActive}/live-location`,
      headers: authHeaders(ana),
    });
    expect(state.json()).toMatchObject({ status: "STOPPED" });
    const battery = await app.inject({
      method: "PUT",
      url: `/journeys/${seed.anaActive}/device-status`,
      headers: authHeaders(ana),
      payload: {
        sequence: 4,
        batteryLevel: 50,
        chargingState: "NOT_CHARGING",
        capturedAt: new Date().toISOString(),
      },
    });
    expect(battery.statusCode).toBeGreaterThanOrEqual(400);
    expect(battery.statusCode).toBeLessThan(500);
    // O próprio histórico continua para a dona.
    expect((await getJourney(app, ana, seed.anaArrived)).statusCode).toBe(200);
  });
});
