import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDatabaseUrl } from "./helpers/test-db.js";

/**
 * Migration 0019 (Trajeto Seguro 2.0, missão 05.03) sobre trajetos já
 * existentes — o estado de produção com a versão 0.1.0 (9).
 *
 * Aditiva: só a coluna `transport_mode` (nula) e um CHECK. Trajetos antigos
 * ficam sem meio de transporte, e a API ANTERIOR continua funcionando depois
 * da migration (rollback da API sem desfazer o banco): ela insere sem a
 * coluna e lê só as colunas que conhece.
 */

const MIGRATIONS = "drizzle";

function databaseUrl(name: string): string {
  const parsed = new URL(getTestDatabaseUrl());
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

const dbName = `${new URL(getTestDatabaseUrl()).pathname.slice(1)}_mig0019`;
let admin: postgres.Sql;
let sql: postgres.Sql;
const ids = { user: "", group: "", journey: "" };
let journeyBefore: Record<string, unknown>;

async function migrateBefore(target: postgres.Sql, tag: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mig0019-"));
  try {
    cpSync(MIGRATIONS, dir, { recursive: true });
    const journalPath = join(dir, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    journal.entries = journal.entries.filter((entry) => entry.tag < tag);
    writeFileSync(journalPath, JSON.stringify(journal));
    await migrate(drizzle(target), { migrationsFolder: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

beforeAll(async () => {
  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) throw new Error(`Nome de banco inválido: ${dbName}`);
  admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => undefined });
  await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE "${dbName}"`);
  sql = postgres(databaseUrl(dbName), { max: 2, onnotice: () => undefined });
  await migrateBefore(sql, "0019");

  // Estado anterior (sintético): uma pessoa, um grupo e um trajeto ativo.
  const [user] = await sql`
    INSERT INTO users (name, email, password_hash)
    VALUES ('Ana Legado', 'ana.legado@example.com', 'hash-sintetico') RETURNING id`;
  const [group] = await sql`INSERT INTO trusted_groups (name) VALUES ('Família') RETURNING id`;
  await sql`
    INSERT INTO group_memberships (group_id, user_id, role)
    VALUES (${group!.id}, ${user!.id}, 'OWNER')`;
  const [journey] = await sql`
    INSERT INTO safe_journeys (user_id, group_id, expected_arrival_at)
    VALUES (${user!.id}, ${group!.id}, now() + interval '30 minutes') RETURNING *`;
  await sql`INSERT INTO safe_journey_groups (journey_id, group_id) VALUES (${journey!.id}, ${group!.id})`;
  ids.user = user!.id;
  ids.group = group!.id;
  ids.journey = journey!.id;
  journeyBefore = { ...journey };

  await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
}, 120_000);

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await admin?.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => undefined);
  await admin?.end({ timeout: 5 });
});

describe("0019 sobre trajetos existentes", () => {
  it("trajeto antigo fica igual, com transport_mode nulo", async () => {
    const [row] = await sql`SELECT * FROM safe_journeys WHERE id = ${ids.journey}`;
    const { transport_mode: mode, ...rest } = row as Record<string, unknown>;
    expect(mode).toBeNull();
    expect(rest).toEqual(journeyBefore);
  });

  it("API anterior (rollback): insere sem a coluna e lê o que conhece", async () => {
    await sql`UPDATE safe_journeys SET status = 'CANCELLED', cancelled_at = now() WHERE id = ${ids.journey}`;
    const [created] = await sql`
      INSERT INTO safe_journeys (user_id, group_id, expected_arrival_at, live_location_enabled)
      VALUES (${ids.user}, ${ids.group}, now() + interval '20 minutes', true)
      RETURNING id, status, transport_mode`;
    expect(created).toMatchObject({ status: "ACTIVE", transport_mode: null });
  });

  it("CHECK: aceita os meios conhecidos e recusa qualquer outro valor", async () => {
    const [row] = await sql`
      SELECT id FROM safe_journeys WHERE status = 'ACTIVE' AND user_id = ${ids.user}`;
    for (const mode of ["CAR", "MOTORCYCLE", "WALK", "BICYCLE", "PUBLIC_TRANSPORT", "OTHER"]) {
      await sql`UPDATE safe_journeys SET transport_mode = ${mode} WHERE id = ${row!.id}`;
    }
    await expect(
      sql`UPDATE safe_journeys SET transport_mode = 'FOGUETE' WHERE id = ${row!.id}`,
    ).rejects.toThrow(/safe_journeys_transport_mode_valid/);
  });
});
