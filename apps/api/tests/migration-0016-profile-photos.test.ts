import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { hashPassword } from "../src/modules/auth/password.js";
import { createTestApp } from "./helpers/app.js";
import { solidJpeg } from "./helpers/images.js";
import { getTestDatabaseUrl } from "./helpers/test-db.js";

/**
 * Migration 0016 (ADR 0022) sobre um banco com contas, grupos e sessões já
 * existentes — o estado em que a produção está com a versão 0.1.0 (6).
 *
 * A 0016 é puramente aditiva: cria `user_profile_photos` vazia e não toca em
 * `users` nem em nenhuma outra tabela. Ninguém ganha foto; todo mundo segue
 * entrando, vendo os grupos e podendo enviar uma foto depois.
 */

const MIGRATIONS = "drizzle";
const PASSWORD = "senhaSegura123";

function databaseUrl(name: string): string {
  const parsed = new URL(getTestDatabaseUrl());
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

const dbName = `${new URL(getTestDatabaseUrl()).pathname.slice(1)}_mig0016`;
const url = databaseUrl(dbName);
let admin: postgres.Sql;
let sql: postgres.Sql;
let app: FastifyInstance;
let usersBefore: unknown[];
let membershipsBefore: unknown[];
const ids = { ana: "", bia: "", group: "" };

async function migrateUntil0015(target: postgres.Sql): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mig0015-"));
  try {
    cpSync(MIGRATIONS, dir, { recursive: true });
    const journalPath = join(dir, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    // Corta da 0016 em diante (uma migration futura não pode entrar antes dela).
    journal.entries = journal.entries.filter((entry) => entry.tag < "0016");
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
  sql = postgres(url, { max: 2, onnotice: () => undefined });
  await migrateUntil0015(sql);

  // Estado anterior: duas contas sintéticas no mesmo grupo.
  const hash = await hashPassword(PASSWORD);
  const [ana] = await sql`
    INSERT INTO users (name, email, password_hash)
    VALUES ('Ana Legado', 'ana.legado@example.com', ${hash}) RETURNING id`;
  const [bia] = await sql`
    INSERT INTO users (name, email, password_hash)
    VALUES ('Bia Legado', 'bia.legado@example.com', ${hash}) RETURNING id`;
  const [group] = await sql`INSERT INTO trusted_groups (name) VALUES ('Família') RETURNING id`;
  await sql`
    INSERT INTO group_memberships (group_id, user_id, role)
    VALUES (${group!.id}, ${ana!.id}, 'OWNER'), (${group!.id}, ${bia!.id}, 'MEMBER')`;
  ids.ana = ana!.id;
  ids.bia = bia!.id;
  ids.group = group!.id;
  usersBefore = [...(await sql`SELECT * FROM users ORDER BY id`)];
  membershipsBefore = [...(await sql`SELECT * FROM group_memberships ORDER BY id`)];

  // A 0016 pelo mesmo caminho do deploy.
  await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
  app = await createTestApp({ databaseUrl: url, profilePhotos: { enabled: true } });
}, 120_000);

afterAll(async () => {
  await app?.close();
  await sql?.end({ timeout: 5 });
  await admin?.end({ timeout: 5 });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { email, password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return res.json().accessToken as string;
}

describe("0016 sobre contas existentes", () => {
  it("cria a tabela vazia e não altera usuários nem memberships", async () => {
    const [{ n }] = (await sql`SELECT count(*)::int AS n FROM user_profile_photos`) as unknown as [
      { n: number },
    ];
    expect(n).toBe(0);
    expect(await sql`SELECT * FROM users ORDER BY id`).toEqual(usersBefore);
    expect(await sql`SELECT * FROM group_memberships ORDER BY id`).toEqual(membershipsBefore);
    const columns = await sql`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'users'`;
    expect(columns.map((c) => c.column_name)).not.toContain("photo");
  });

  it("conta antiga entra, aparece sem foto e consegue enviar a primeira", async () => {
    const token = await login("ana.legado@example.com");
    const headers = { authorization: `Bearer ${token}` };
    const me = await app.inject({ method: "GET", url: "/me", headers });
    expect(me.statusCode).toBe(200);
    expect(me.json().profilePhoto).toBeNull();

    const members = await app.inject({
      method: "GET",
      url: `/groups/${ids.group}/members`,
      headers,
    });
    expect(members.statusCode).toBe(200);
    expect(
      members.json().every((m: { profilePhotoVersion: unknown }) => m.profilePhotoVersion === null),
    ).toBe(true);

    const put = await app.inject({
      method: "PUT",
      url: "/me/profile-photo",
      headers: { ...headers, "content-type": "image/jpeg", "if-none-match": "*" },
      payload: await solidJpeg(),
    });
    expect(put.statusCode).toBe(200);

    const biaToken = await login("bia.legado@example.com");
    const seen = await app.inject({
      method: "GET",
      url: `/users/${ids.ana}/profile-photo`,
      headers: { authorization: `Bearer ${biaToken}` },
    });
    expect(seen.statusCode).toBe(200);
  });

  it("FK em cascata: apagar a linha do usuário apaga a foto", async () => {
    const [{ n: before }] = (await sql`
      SELECT count(*)::int AS n FROM user_profile_photos WHERE user_id = ${ids.ana}`) as unknown as [
      { n: number },
    ];
    expect(before).toBe(1);
    await sql`DELETE FROM group_memberships WHERE user_id = ${ids.ana}`;
    await sql`DELETE FROM users WHERE id = ${ids.ana}`;
    const [{ n: after }] = (await sql`
      SELECT count(*)::int AS n FROM user_profile_photos WHERE user_id = ${ids.ana}`) as unknown as [
      { n: number },
    ];
    expect(after).toBe(0);
  });

  it("CHECKs do banco recusam conteúdo fora do contrato", async () => {
    const valid = await solidJpeg();
    await expect(
      sql`INSERT INTO user_profile_photos (user_id, content, media_type, width, height, byte_size, version)
          VALUES (${ids.bia}, ${valid}, 'image/svg+xml', 256, 256, ${valid.length}, 'abcdefghijklmnopqrstuv')`,
    ).rejects.toThrow();
    await expect(
      sql`INSERT INTO user_profile_photos (user_id, content, media_type, width, height, byte_size, version)
          VALUES (${ids.bia}, ${valid}, 'image/jpeg', 256, 256, ${valid.length + 1}, 'abcdefghijklmnopqrstuv')`,
    ).rejects.toThrow();
    const tooBig = Buffer.alloc(131073, 1);
    await expect(
      sql`INSERT INTO user_profile_photos (user_id, content, media_type, width, height, byte_size, version)
          VALUES (${ids.bia}, ${tooBig}, 'image/jpeg', 256, 256, ${tooBig.length}, 'abcdefghijklmnopqrstuv')`,
    ).rejects.toThrow();
  });

  it("todas as migrations registradas uma única vez", async () => {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
      entries: unknown[];
    };
    const [counted] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
    expect(counted!.n).toBe(journal.entries.length);
  });
});
