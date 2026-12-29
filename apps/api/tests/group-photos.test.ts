import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { createTestApp } from "./helpers/app.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup, setRole } from "./helpers/groups.js";
import { jpegWithGpsExif, solidJpeg, SVG } from "./helpers/images.js";
import { drainOutbox } from "./helpers/outbox.js";
import { createCleaner } from "./helpers/test-db.js";

/**
 * Foto do grupo (missão 05.03): reaproveita a normalização da foto de perfil
 * (sem EXIF/GPS), leitura só por membros, escrita por OWNER/ADMIN, versão
 * otimista, ciclo de vida com o grupo e o interruptor das fotos. Sintético.
 */

let app: FastifyInstance;
let offApp: FastifyInstance;
const cleaner = createCleaner();

beforeAll(async () => {
  app = await createTestApp({ profilePhotos: { enabled: true } });
  offApp = await createTestApp({ profilePhotos: { enabled: false } });
});
afterAll(async () => {
  await app.close();
  await offApp.close();
  await cleaner.close();
});
beforeEach(async () => {
  await cleaner.truncate();
});

function put(
  user: TestUser,
  groupId: string,
  body: Buffer | string,
  pre: { ifMatch?: string; ifNoneMatch?: string } | "none" = { ifNoneMatch: "*" },
  target: FastifyInstance = app,
) {
  const headers: Record<string, string> = { ...authHeaders(user), "content-type": "image/jpeg" };
  if (pre !== "none") {
    if (pre.ifMatch) headers["if-match"] = `"${pre.ifMatch}"`;
    if (pre.ifNoneMatch) headers["if-none-match"] = pre.ifNoneMatch;
  }
  return target.inject({ method: "PUT", url: `/groups/${groupId}/photo`, headers, payload: body });
}

function get(user: TestUser, groupId: string, extra: Record<string, string> = {}) {
  return app.inject({
    method: "GET",
    url: `/groups/${groupId}/photo`,
    headers: { ...authHeaders(user), ...extra },
  });
}

function remove(user: TestUser, groupId: string, ifMatch?: string) {
  return app.inject({
    method: "DELETE",
    url: `/groups/${groupId}/photo`,
    headers: { ...authHeaders(user), ...(ifMatch ? { "if-match": `"${ifMatch}"` } : {}) },
  });
}

async function setup() {
  const owner = await registerUser(app, { name: "Dona" });
  const adminUser = await registerUser(app, { name: "Admin" });
  const member = await registerUser(app, { name: "Membro" });
  const outsider = await registerUser(app, { name: "Fora" });
  const groupId = await createGroup(app, owner, "Família");
  await addMember(app, owner, groupId, adminUser);
  await addMember(app, owner, groupId, member);
  await setRole(app, owner, groupId, adminUser, "ADMIN");
  return { owner, adminUser, member, outsider, groupId };
}

describe("foto do grupo", () => {
  it("OWNER envia; membros leem JPEG normalizado SEM EXIF/GPS; lista e detalhe trazem a versão", async () => {
    const { owner, member, groupId } = await setup();
    const original = await jpegWithGpsExif();
    expect((await sharp(original).metadata()).exif).toBeDefined();
    const res = await put(owner, groupId, original);
    expect(res.statusCode, res.payload).toBe(200);
    const version = res.json().photo.version as string;

    const read = await get(member, groupId);
    expect(read.statusCode).toBe(200);
    expect(read.headers["content-type"]).toBe("image/jpeg");
    expect(read.headers["cache-control"]).toBe("private, no-store");
    expect(read.headers.etag).toBe(`"${version}"`);
    const meta = await sharp(read.rawPayload).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.width).toBe(256);
    expect((await get(member, groupId, { "if-none-match": `"${version}"` })).statusCode).toBe(304);

    const list = await app.inject({ method: "GET", url: "/groups", headers: authHeaders(member) });
    expect(list.json()[0].photoVersion).toBe(version);
    const detail = await app.inject({
      method: "GET",
      url: `/groups/${groupId}`,
      headers: authHeaders(member),
    });
    expect(detail.json().photoVersion).toBe(version);
  });

  it("permissões: ADMIN troca e remove; MEMBER 403; fora 404 (até para ler)", async () => {
    const { owner, adminUser, member, outsider, groupId } = await setup();
    const first = await put(owner, groupId, await solidJpeg());
    const version = first.json().photo.version as string;

    expect((await put(member, groupId, await solidJpeg(), { ifMatch: version })).statusCode).toBe(
      403,
    );
    expect((await put(outsider, groupId, await solidJpeg(), { ifMatch: version })).statusCode).toBe(
      404,
    );
    expect((await remove(member, groupId)).statusCode).toBe(403);
    expect((await remove(outsider, groupId)).statusCode).toBe(404);
    const outsiderRead = await get(outsider, groupId);
    const missing = await get(outsider, "00000000-0000-4000-8000-000000000000");
    expect(outsiderRead.statusCode).toBe(404);
    expect(outsiderRead.json().code).toBe(missing.json().code);

    const swapped = await put(adminUser, groupId, await solidJpeg(), { ifMatch: version });
    expect(swapped.statusCode).toBe(200);
    expect((await remove(adminUser, groupId)).statusCode).toBe(204);
    expect((await get(member, groupId)).statusCode).toBe(404);
    const detail = await app.inject({
      method: "GET",
      url: `/groups/${groupId}`,
      headers: authHeaders(member),
    });
    expect(detail.json().photoVersion).toBeNull();
  });

  it("pré-condição: sem cabeçalho 428; versão antiga 412; criar de novo com * 412", async () => {
    const { owner, groupId } = await setup();
    expect((await put(owner, groupId, await solidJpeg(), "none")).statusCode).toBe(428);
    const v1 = (await put(owner, groupId, await solidJpeg())).json().photo.version as string;
    expect((await put(owner, groupId, await solidJpeg())).statusCode).toBe(412);
    const v2 = (await put(owner, groupId, await solidJpeg(), { ifMatch: v1 })).json().photo
      .version as string;
    expect(v2).not.toBe(v1);
    expect((await put(owner, groupId, await solidJpeg(), { ifMatch: v1 })).statusCode).toBe(412);
    expect((await remove(owner, groupId, v1)).statusCode).toBe(412);
    expect((await remove(owner, groupId, v2)).statusCode).toBe(204);
    // Idempotente.
    expect((await remove(owner, groupId)).statusCode).toBe(204);
  });

  it("recusa conteúdo que não é imagem (SVG) sem gravar nada", async () => {
    const { owner, groupId } = await setup();
    const res = await put(owner, groupId, SVG);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    const [row] = await cleaner.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM trusted_group_photos`;
    expect(row?.count).toBe(0);
  });

  it("some com o grupo e a auditoria não leva bytes nem nome", async () => {
    const { owner, groupId } = await setup();
    await put(owner, groupId, await solidJpeg());
    await drainOutbox(app);
    const audit = await cleaner.sql<{ event_type: string; metadata: unknown }[]>`
      SELECT event_type, metadata FROM audit_events WHERE event_type LIKE 'GROUP_PHOTO_%'`;
    expect(audit.map((a) => a.event_type)).toEqual(["GROUP_PHOTO_UPDATED"]);
    expect(JSON.stringify(audit)).not.toMatch(/jpeg|base64|Família/i);

    const del = await app.inject({
      method: "DELETE",
      url: `/groups/${groupId}`,
      headers: authHeaders(owner),
      payload: { confirmName: "Família" },
    });
    expect(del.statusCode).toBe(204);
    const [row] = await cleaner.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM trusted_group_photos`;
    expect(row?.count).toBe(0);
  });

  it("interruptor desligado: enviar e ler 404 PROFILE_PHOTOS_UNAVAILABLE; remover vale", async () => {
    const { owner, groupId } = await setup();
    const res = await put(owner, groupId, await solidJpeg(), { ifNoneMatch: "*" }, offApp);
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("PROFILE_PHOTOS_UNAVAILABLE");
    const read = await offApp.inject({
      method: "GET",
      url: `/groups/${groupId}/photo`,
      headers: authHeaders(owner),
    });
    expect(read.json().code).toBe("PROFILE_PHOTOS_UNAVAILABLE");
    const del = await offApp.inject({
      method: "DELETE",
      url: `/groups/${groupId}/photo`,
      headers: authHeaders(owner),
    });
    expect(del.statusCode).toBe(204);
  });

  it("Codex P2: trocar/remover a foto e renomear avisam o grupo (GROUP_UPDATED, só o id)", async () => {
    const { owner, groupId } = await setup();
    const v = (await put(owner, groupId, await solidJpeg())).json().photo.version as string;
    await remove(owner, groupId, v);
    await app.inject({
      method: "PATCH",
      url: `/groups/${groupId}`,
      headers: authHeaders(owner),
      payload: { name: "Família Nova" },
    });
    const rows = await cleaner.sql<{ group_id: string; payload: Record<string, unknown> }[]>`
      SELECT group_id, payload FROM outbox_events
      WHERE event_type = 'REALTIME_GROUP_UPDATED' AND aggregate_id = ${groupId}`;
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.group_id).toBe(groupId);
      expect(row.payload).toMatchObject({ groupId });
      expect(JSON.stringify(row.payload)).not.toMatch(/name|photo|content|Família/i);
    }
    // Entrega: vira GROUP_UPDATED aos membros, sem erro.
    await drainOutbox(app);
    const [pending] = await cleaner.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM outbox_events
      WHERE event_type = 'REALTIME_GROUP_UPDATED' AND status <> 'PROCESSED'`;
    expect(pending?.count).toBe(0);
  });

  it("sem token: 401 antes de ler o corpo", async () => {
    const { groupId } = await setup();
    const res = await app.inject({
      method: "PUT",
      url: `/groups/${groupId}/photo`,
      headers: { "content-type": "image/jpeg", "if-none-match": "*" },
      payload: await solidJpeg(),
    });
    expect(res.statusCode).toBe(401);
  });
});
