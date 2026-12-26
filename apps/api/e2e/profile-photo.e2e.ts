import { randomUUID } from "node:crypto";
import postgres from "postgres";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jpegWithGpsExif, solidJpeg, solidPng } from "../tests/helpers/images.js";
import {
  E2E_PASSWORD,
  E2eClient,
  SYNTHETIC_POINT,
  e2eDatabaseUrl,
  ensureDatabase,
  resetDatabase,
  startApi,
  uniqueEmail,
  type ApiProcess,
  type E2eUser,
} from "./harness.js";

/**
 * E2E — Foto de Perfil e Avatar no Mapa v1 (ADR 0022) contra o processo REAL
 * da API e PostgreSQL descartável. Imagens 100% sintéticas (cores sólidas e
 * EXIF/GPS fictícios gerados no teste).
 *
 * Banco e processo próprios: começa com `PROFILE_PHOTOS_ENABLED=true`; no fim
 * reinicia com a flag desligada para provar que nada se perde e que o app
 * publicado (versionCode 6, que não conhece fotos) continua funcionando.
 */
const databaseUrl = e2eDatabaseUrl("safecircle_e2e_profile_photo");
const PORT = Number(process.env.E2E_PROFILE_PHOTO_PORT ?? 3462);
let sql: postgres.Sql;
let running: ApiProcess | null = null;
let api: E2eClient;

async function start(enabled: boolean): Promise<void> {
  await running?.stop();
  running = await startApi({
    port: PORT,
    databaseUrl,
    env: {
      PROFILE_PHOTOS_ENABLED: enabled ? "true" : "false",
      // Trajeto multigrupos ligado para o cenário E2E-05 (ADR 0021).
      MULTI_GROUP_JOURNEYS_ENABLED: "true",
    },
  });
  api = new E2eClient(running.url);
}

beforeAll(async () => {
  await ensureDatabase(databaseUrl);
  await resetDatabase(databaseUrl);
  sql = postgres(databaseUrl, { max: 1 });
  await start(true);
}, 120_000);
afterAll(async () => {
  await running?.stop();
  await sql.end({ timeout: 5 });
});

interface PhotoResponse {
  status: number;
  etag: string | null;
  bytes: Buffer;
  headers: Headers;
  json: { code?: string; profilePhoto?: { version: string; updatedAt: string } } | null;
}

/** Requisição binária (o E2eClient só fala JSON). */
async function raw(
  method: string,
  path: string,
  token: string,
  options: { body?: Buffer; contentType?: string; headers?: Record<string, string> } = {},
): Promise<PhotoResponse> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    ...(options.headers ?? {}),
  };
  if (options.body) headers["content-type"] = options.contentType ?? "image/jpeg";
  const res = await fetch(`${api.baseUrl}${path}`, {
    method,
    headers,
    body: options.body ? new Uint8Array(options.body) : undefined,
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let json: PhotoResponse["json"] = null;
  if ((res.headers.get("content-type") ?? "").includes("json") && bytes.length > 0) {
    json = JSON.parse(bytes.toString("utf8")) as PhotoResponse["json"];
  }
  return { status: res.status, etag: res.headers.get("etag"), bytes, headers: res.headers, json };
}

const upload = (user: E2eUser, body: Buffer, precondition: Record<string, string>) =>
  raw("PUT", "/me/profile-photo", user.accessToken, { body, headers: precondition });
const readPhoto = (viewer: E2eUser, target: E2eUser, headers: Record<string, string> = {}) =>
  raw("GET", `/users/${target.id}/profile-photo`, viewer.accessToken, { headers });

async function invite(owner: E2eUser, groupId: string, member: E2eUser): Promise<string> {
  const res = await api.call<{ id: string }>("POST", `/groups/${groupId}/invitations`, {
    token: owner.accessToken,
    body: { email: member.email },
  });
  expect(res.status).toBe(201);
  return res.json.id;
}

describe("E2E foto de perfil", () => {
  it("PHOTO-E2E-01: cadastro → envio; servidor normaliza (256×256 JPEG) e remove EXIF/GPS", async () => {
    const ana = await api.register("Ana Foto", uniqueEmail("ana"));
    const before = await api.call<{ profilePhoto: unknown }>("GET", "/me", {
      token: ana.accessToken,
    });
    expect(before.json.profilePhoto).toBeNull();

    const created = await upload(ana, await jpegWithGpsExif(), { "if-none-match": "*" });
    expect(created.status, JSON.stringify(created.json)).toBe(200);
    const version = created.json!.profilePhoto!.version;
    expect(created.etag).toBe(`"${version}"`);

    const me = await api.call<{ profilePhoto: { version: string } }>("GET", "/me", {
      token: ana.accessToken,
    });
    expect(me.json.profilePhoto.version).toBe(version);
    expect(JSON.stringify(me.json)).not.toMatch(/base64|\/9j\//);

    const own = await raw("GET", "/me/profile-photo", ana.accessToken);
    expect(own.status).toBe(200);
    expect(own.headers.get("content-type")).toBe("image/jpeg");
    expect(own.headers.get("cache-control")).toBe("private, no-store");
    const meta = await sharp(own.bytes).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 256, 256]);
    expect(meta.exif).toBeUndefined();
    expect(own.bytes.includes(Buffer.from("SyntheticCam"))).toBe(false);
    expect(own.bytes.length).toBeLessThanOrEqual(128 * 1024);

    // Só a versão normalizada fica no banco.
    const [row] = await sql<Array<{ byte_size: number; media_type: string }>>`
      SELECT byte_size, media_type FROM user_profile_photos WHERE user_id = ${ana.id}`;
    expect(row).toMatchObject({ media_type: "image/jpeg", byte_size: own.bytes.length });
  });

  it("PHOTO-E2E-02: membro do grupo vê; quem está de fora, convite pendente e ids inválidos recebem o mesmo 404", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bia = await api.register("Bia", uniqueEmail("bia"));
    const caio = await api.register("Caio", uniqueEmail("caio"));
    const dani = await api.register("Dani", uniqueEmail("dani"));
    const groupId = await api.createGroupWith(ana, "Família", [bia]);
    await invite(ana, groupId, dani); // pendente: não aceito
    await upload(ana, await solidJpeg(), { "if-none-match": "*" });

    const seen = await readPhoto(bia, ana);
    expect(seen.status).toBe(200);
    expect(seen.headers.get("vary")).toMatch(/authorization/i);
    // Revalidação barata: 304 sem corpo.
    const again = await readPhoto(bia, ana, { "if-none-match": seen.etag! });
    expect(again.status).toBe(304);
    expect(again.bytes.length).toBe(0);

    const denied = [
      await readPhoto(caio, ana),
      await readPhoto(dani, ana),
      await raw("GET", `/users/${randomUUID()}/profile-photo`, bia.accessToken),
      await raw("GET", "/users/nao-e-uuid/profile-photo", bia.accessToken),
    ];
    for (const res of denied) {
      expect(res.status).toBe(404);
      expect(res.json).toMatchObject({ code: "PROFILE_PHOTO_NOT_FOUND" });
    }
    // Sem token: 401.
    const anon = await fetch(`${api.baseUrl}/users/${ana.id}/profile-photo`);
    expect(anon.status).toBe(401);

    // A lista de membros traz só a versão (nada de imagem).
    const members = await api.call<Array<{ id: string; profilePhotoVersion: string | null }>>(
      "GET",
      `/groups/${groupId}/members`,
      { token: bia.accessToken },
    );
    expect(members.json.find((m) => m.id === ana.id)?.profilePhotoVersion).toEqual(
      expect.any(String),
    );
    expect(members.json.find((m) => m.id === bia.id)?.profilePhotoVersion).toBeNull();
  });

  it("PHOTO-E2E-03: sair do grupo revoga o acesso na próxima leitura", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bia = await api.register("Bia", uniqueEmail("bia"));
    const groupId = await api.createGroupWith(ana, "Amigos", [bia]);
    await upload(ana, await solidJpeg(), { "if-none-match": "*" });
    expect((await readPhoto(bia, ana)).status).toBe(200);

    const left = await api.call("DELETE", `/groups/${groupId}/members/me`, {
      token: bia.accessToken,
    });
    expect(left.status).toBe(204);
    expect((await readPhoto(bia, ana)).status).toBe(404);
    // Ex-membro também não vê a si próprio sendo visto: ana não lê bia.
    expect((await readPhoto(ana, bia)).status).toBe(404);
  });

  it("PHOTO-E2E-04: trocar e remover; versões antigas são recusadas e não recriam a foto", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bia = await api.register("Bia", uniqueEmail("bia"));
    await api.createGroupWith(ana, "Casa", [bia]);
    const first = await upload(ana, await solidJpeg(300, 300, "#aa0000"), { "if-none-match": "*" });
    const v1 = first.json!.profilePhoto!.version;

    // Segundo "aparelho" tentando criar de novo: 412.
    expect((await upload(ana, await solidPng(), { "if-none-match": "*" })).status).toBe(412);
    // Sem pré-condição: 428.
    expect((await upload(ana, await solidPng(), {})).status).toBe(428);

    const second = await upload(ana, await solidPng(), { "if-match": `"${v1}"` });
    expect(second.status).toBe(200);
    const v2 = second.json!.profilePhoto!.version;
    expect(v2).not.toBe(v1);
    // Quem tinha a v1 em cache recebe a nova (não 304).
    const refreshed = await readPhoto(bia, ana, { "if-none-match": `"${v1}"` });
    expect(refreshed.status).toBe(200);
    expect(refreshed.etag).toBe(`"${v2}"`);
    // Troca com versão velha: 412.
    expect((await upload(ana, await solidJpeg(), { "if-match": `"${v1}"` })).status).toBe(412);

    const removed = await raw("DELETE", "/me/profile-photo", ana.accessToken, {
      headers: { "if-match": `"${v2}"` },
    });
    expect(removed.status).toBe(204);
    expect((await readPhoto(bia, ana)).status).toBe(404);
    // Envio atrasado baseado na v2 não recria a foto removida.
    expect((await upload(ana, await solidJpeg(), { "if-match": `"${v2}"` })).status).toBe(412);
    const [{ count } = { count: -1 }] = await sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM user_profile_photos WHERE user_id = ${ana.id}`;
    expect(count).toBe(0);
  });

  it("PHOTO-E2E-05: trajeto multigrupos — cada grupo do trajeto vê o avatar; foto não amplia nada", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bia = await api.register("Bia", uniqueEmail("bia"));
    const caio = await api.register("Caio", uniqueEmail("caio"));
    const A = await api.createGroupWith(bia, "Família", [ana]);
    const B = await api.createGroupWith(caio, "Trabalho", [ana]);
    await upload(ana, await solidJpeg(), { "if-none-match": "*" });

    // UM trajeto compartilhado com os dois grupos.
    const journey = await api.call<{ id: string; groups: Array<{ id: string }> }>(
      "POST",
      "/journeys",
      {
        token: ana.accessToken,
        body: { groupIds: [A, B], durationMinutes: 30 },
        idempotencyKey: randomUUID(),
      },
    );
    expect(journey.status, JSON.stringify(journey.json)).toBe(201);
    expect(journey.json.groups.map((g) => g.id)).toEqual([A, B]);
    for (const viewer of [bia, caio]) {
      const seen = await api.call<{ user: { id: string } }>("GET", `/journeys/${journey.json.id}`, {
        token: viewer.accessToken,
      });
      expect(seen.json.user.id).toBe(ana.id);
      // A resposta do trajeto não carrega imagem nem URL de foto.
      expect(JSON.stringify(seen.json)).not.toMatch(/base64|\/9j\/|profile-photo/);
      expect((await readPhoto(viewer, ana)).status).toBe(200);
    }
    await api.call("POST", `/journeys/${journey.json.id}/cancel`, { token: ana.accessToken });
    // Bia e Caio não compartilham grupo: a foto de um não é visível ao outro.
    await upload(caio, await solidJpeg(), { "if-none-match": "*" });
    expect((await readPhoto(bia, caio)).status).toBe(404);
  });

  it("PHOTO-E2E-06: exclusão de conta apaga a foto; o token antigo não envia mais nada", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bia = await api.register("Bia", uniqueEmail("bia"));
    const groupId = await api.createGroupWith(ana, "Grupo", [bia]);
    await upload(ana, await solidJpeg(), { "if-none-match": "*" });
    // Ana transfere o grupo para poder excluir a conta.
    await api.call("POST", `/groups/${groupId}/transfer-ownership`, {
      token: ana.accessToken,
      body: { userId: bia.id },
    });
    const preview = await api.call<{ impact: { profilePhoto: boolean } }>(
      "GET",
      "/me/account-deletion",
      { token: ana.accessToken },
    );
    expect(preview.json.impact.profilePhoto).toBe(true);
    const deleted = await api.call("POST", "/me/delete-account", {
      token: ana.accessToken,
      body: { password: E2E_PASSWORD },
    });
    expect(deleted.status).toBe(204);

    const [{ count } = { count: -1 }] = await sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM user_profile_photos WHERE user_id = ${ana.id}`;
    expect(count).toBe(0);
    expect((await readPhoto(bia, ana)).status).toBe(404);
    expect((await upload(ana, await solidJpeg(), { "if-none-match": "*" })).status).toBe(401);
  });

  it("PHOTO-E2E-07: exportação de dados inclui a própria foto (Base64, sem EXIF)", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    await upload(ana, await jpegWithGpsExif(), { "if-none-match": "*" });
    const exported = await api.call<{
      profilePhoto: { encoding: string; data: string; mediaType: string } | null;
    }>("GET", "/me/privacy/export", { token: ana.accessToken });
    expect(exported.status).toBe(200);
    expect(exported.json.profilePhoto).toMatchObject({
      encoding: "base64",
      mediaType: "image/jpeg",
    });
    const bytes = Buffer.from(exported.json.profilePhoto!.data, "base64");
    expect((await sharp(bytes).metadata()).exif).toBeUndefined();
  });

  it("PHOTO-E2E-08: flag DESLIGADA — nada se perde; envio indisponível; remover continua possível; app antigo segue", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bia = await api.register("Bia", uniqueEmail("bia"));
    const groupId = await api.createGroupWith(ana, "Família", [bia]);
    const created = await upload(ana, await solidJpeg(), { "if-none-match": "*" });
    const version = created.json!.profilePhoto!.version;

    await start(false);
    try {
      const caps = await api.call<{ enabled: boolean }>("GET", "/me/profile-photo/capabilities", {
        token: ana.accessToken,
      });
      expect(caps.json.enabled).toBe(false);
      const put = await upload(ana, await solidJpeg(), { "if-match": `"${version}"` });
      expect([put.status, put.json?.code]).toEqual([404, "PROFILE_PHOTOS_UNAVAILABLE"]);
      expect((await readPhoto(bia, ana)).status).toBe(404);

      // Dado preservado (sem perda) e visível no /me como resumo.
      const me = await api.call<{ profilePhoto: { version: string } | null }>("GET", "/me", {
        token: ana.accessToken,
      });
      expect(me.json.profilePhoto?.version).toBe(version);

      // "App publicado" (versionCode 6): só endpoints antigos — login, grupos,
      // membros, SOS — tudo funciona e nenhuma resposta carrega imagem.
      const login = await api.login(bia.email, E2E_PASSWORD);
      expect(login.status).toBe(200);
      const members = await api.call("GET", `/groups/${groupId}/members`, {
        token: login.json.accessToken,
      });
      expect(members.status).toBe(200);
      expect(JSON.stringify(members.json)).not.toMatch(/base64|\/9j\//);
      const sos = await api.call<{ id: string }>("POST", "/alerts", {
        token: bia.accessToken,
        body: { groupId, location: SYNTHETIC_POINT },
        idempotencyKey: randomUUID(),
      });
      expect(sos.status, JSON.stringify(sos.json)).toBe(201);
      await api.call("POST", `/alerts/${sos.json.id}/cancel`, { token: bia.accessToken });

      // Remover a foto existente continua possível com a flag desligada.
      const removed = await raw("DELETE", "/me/profile-photo", ana.accessToken);
      expect(removed.status).toBe(204);
    } finally {
      await start(true);
    }
    const after = await api.call<{ profilePhoto: unknown }>("GET", "/me", {
      token: ana.accessToken,
    });
    expect(after.json.profilePhoto).toBeNull();
  });
});
