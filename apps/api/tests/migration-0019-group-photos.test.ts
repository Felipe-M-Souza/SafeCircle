import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { solidJpeg } from "./helpers/images.js";
import { getTestDatabaseUrl } from "./helpers/test-db.js";

/**
 * Migration 0019 (missão 05.03, foto do grupo) sobre um banco com grupos já
 * existentes. Puramente aditiva: cria `trusted_group_photos` vazia e não toca
 * em nenhuma outra tabela — a API anterior (rollback) continua funcionando.
 */

const MIGRATIONS = "drizzle";

function databaseUrl(name: string): string {
  const parsed = new URL(getTestDatabaseUrl());
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

const dbName = `${new URL(getTestDatabaseUrl()).pathname.slice(1)}_mig0019g`;
let admin: postgres.Sql;
let sql: postgres.Sql;
const ids = { user: "", group: "", other: "" };
let groupBefore: Record<string, unknown>;

async function migrateBefore(target: postgres.Sql, tag: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mig0019g-"));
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

  // Estado anterior (sintético): uma pessoa e dois grupos.
  const [user] = await sql`
    INSERT INTO users (name, email, password_hash)
    VALUES ('Ana Legado', 'ana.legado@example.com', 'hash-sintetico') RETURNING id`;
  const [group] = await sql`INSERT INTO trusted_groups (name) VALUES ('Família') RETURNING *`;
  const [other] = await sql`INSERT INTO trusted_groups (name) VALUES ('Amigos') RETURNING id`;
  for (const g of [group!.id, other!.id]) {
    await sql`
      INSERT INTO group_memberships (group_id, user_id, role) VALUES (${g}, ${user!.id}, 'OWNER')`;
  }
  ids.user = user!.id;
  ids.group = group!.id;
  ids.other = other!.id;
  groupBefore = { ...group };

  await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
}, 120_000);

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await admin?.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => undefined);
  await admin?.end({ timeout: 5 });
});

async function insertPhoto(groupId: string, userId: string | null) {
  const content = await solidJpeg();
  await sql`
    INSERT INTO trusted_group_photos
      (group_id, content, media_type, width, height, byte_size, version, updated_by_user_id)
    VALUES (${groupId}, ${content}, 'image/jpeg', 256, 256, ${content.length},
            'versao-sintetica-0001', ${userId})`;
}

describe("0019 (foto do grupo) sobre grupos existentes", () => {
  it("grupos antigos ficam iguais e sem foto", async () => {
    const [row] = await sql`SELECT * FROM trusted_groups WHERE id = ${ids.group}`;
    expect(row).toEqual(groupBefore);
    const [photos] = await sql`SELECT count(*)::int AS count FROM trusted_group_photos`;
    expect(photos!.count).toBe(0);
  });

  it("API anterior (rollback): renomeia, cria e exclui grupos sem conhecer a tabela", async () => {
    await insertPhoto(ids.other, ids.user);
    await sql`UPDATE trusted_groups SET name = 'Amigos 2' WHERE id = ${ids.other}`;
    const [created] = await sql`INSERT INTO trusted_groups (name) VALUES ('Novo') RETURNING id`;
    await sql`DELETE FROM trusted_groups WHERE id = ${created!.id}`;
    // Excluir o grupo (como faz a exclusão de conta da API anterior) leva a foto junto.
    await sql`DELETE FROM trusted_groups WHERE id = ${ids.other}`;
    const [left] = await sql`
      SELECT count(*)::int AS count FROM trusted_group_photos WHERE group_id = ${ids.other}`;
    expect(left!.count).toBe(0);
  });

  it("conta excluída: a foto do grupo fica, sem o autor (SET NULL)", async () => {
    await insertPhoto(ids.group, ids.user);
    await sql`DELETE FROM users WHERE id = ${ids.user}`;
    const [row] = await sql`
      SELECT updated_by_user_id FROM trusted_group_photos WHERE group_id = ${ids.group}`;
    expect(row!.updated_by_user_id).toBeNull();
  });

  it("CHECKs: só JPEG, tamanho coerente e versão de 16..64", async () => {
    const content = await solidJpeg();
    await expect(
      sql`INSERT INTO trusted_group_photos
            (group_id, content, media_type, width, height, byte_size, version)
          VALUES (${ids.group}, ${content}, 'image/png', 1, 1, ${content.length}, 'versao-sintetica-0002')
          ON CONFLICT (group_id) DO UPDATE SET media_type = EXCLUDED.media_type`,
    ).rejects.toThrow(/trusted_group_photos_media_type/);
    await expect(
      sql`UPDATE trusted_group_photos SET byte_size = 1 WHERE group_id = ${ids.group}`,
    ).rejects.toThrow(/trusted_group_photos_byte_size/);
    await expect(
      sql`UPDATE trusted_group_photos SET version = 'curta' WHERE group_id = ${ids.group}`,
    ).rejects.toThrow(/trusted_group_photos_version_length/);
  });
});
