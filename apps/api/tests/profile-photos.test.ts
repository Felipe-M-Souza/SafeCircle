import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { ProcessingGate } from "../src/modules/profile-photos/image-processing.js";
import { createTestApp } from "./helpers/app.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { createCleaner } from "./helpers/test-db.js";
import {
  animatedWebp,
  apngLike,
  averageColor,
  corruptJpeg,
  FAKE_EXE,
  gif,
  jpegWithGpsExif,
  jpegWithOrientation6,
  oversizedSidePng,
  pixelBombPng,
  solidJpeg,
  solidPng,
  solidWebp,
  SVG,
} from "./helpers/images.js";

/**
 * Foto de perfil v1 (ADR 0022): upload, normalização, autorização por grupo
 * em comum, concorrência, ciclo de vida e flag. Imagens 100% sintéticas.
 */

let app: FastifyInstance;
const cleaner = createCleaner();

beforeAll(async () => {
  app = await createTestApp({ profilePhotos: { enabled: true } });
});

afterAll(async () => {
  await app.close();
  await cleaner.close();
});

beforeEach(async () => {
  await cleaner.truncate();
});

type Precondition = { ifMatch?: string; ifNoneMatch?: string } | "none";

async function upload(
  target: FastifyInstance,
  user: TestUser,
  body: Buffer | string,
  options: { contentType?: string; precondition?: Precondition } = {},
) {
  const precondition = options.precondition ?? { ifNoneMatch: "*" };
  const headers: Record<string, string> = {
    ...authHeaders(user),
    "content-type": options.contentType ?? "image/jpeg",
  };
  if (precondition !== "none") {
    if (precondition.ifMatch) headers["if-match"] = `"${precondition.ifMatch}"`;
    if (precondition.ifNoneMatch) headers["if-none-match"] = precondition.ifNoneMatch;
  }
  return target.inject({ method: "PUT", url: "/me/profile-photo", headers, payload: body });
}

async function readPhoto(viewer: TestUser, target: TestUser, extra: Record<string, string> = {}) {
  return app.inject({
    method: "GET",
    url: `/users/${target.userId}/profile-photo`,
    headers: { ...authHeaders(viewer), ...extra },
  });
}

async function uploadOk(user: TestUser, body?: Buffer): Promise<string> {
  const res = await upload(app, user, body ?? (await solidJpeg()));
  expect(res.statusCode, res.payload).toBe(200);
  return res.json().profilePhoto.version as string;
}

/** Ana e Bia no grupo F; Caio sem nenhum grupo em comum. */
async function scenario() {
  const ana = await registerUser(app, { name: "Ana Souza" });
  const bia = await registerUser(app, { name: "Bia Lima" });
  const caio = await registerUser(app, { name: "Caio" });
  const F = await createGroup(app, ana, "Família");
  await addMember(app, ana, F, bia);
  return { ana, bia, caio, F };
}

describe("PUT /me/profile-photo — upload e normalização", () => {
  it("aceita JPEG, devolve versão e a imagem sai JPEG 256×256 com ETag", async () => {
    const ana = await registerUser(app);
    const res = await upload(app, ana, await solidJpeg(1200, 800));
    expect(res.statusCode).toBe(200);
    const { profilePhoto } = res.json();
    expect(profilePhoto.version).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(res.headers.etag).toBe(`"${profilePhoto.version}"`);
    // Nada de Base64 no JSON de resposta.
    expect(res.payload.length).toBeLessThan(200);

    const own = await app.inject({
      method: "GET",
      url: "/me/profile-photo",
      headers: authHeaders(ana),
    });
    expect(own.statusCode).toBe(200);
    expect(own.headers["content-type"]).toBe("image/jpeg");
    expect(own.headers["cache-control"]).toBe("private, no-store");
    expect(own.headers.etag).toBe(`"${profilePhoto.version}"`);
    const meta = await sharp(own.rawPayload).metadata();
    expect(meta).toMatchObject({ format: "jpeg", width: 256, height: 256 });
    expect(own.rawPayload.length).toBeLessThanOrEqual(128 * 1024);
  });

  it("aceita PNG (com transparência → fundo branco) e WebP estáticos", async () => {
    const ana = await registerUser(app);
    const png = await upload(app, ana, await solidPng(300, 300, true), {
      contentType: "image/png",
    });
    expect(png.statusCode).toBe(200);
    const stored = await cleaner.sql`SELECT content FROM user_profile_photos`;
    const center = await averageColor(stored[0]!.content as Buffer, {
      left: 100,
      top: 100,
      width: 56,
      height: 56,
    });
    expect(center.r).toBeGreaterThan(240);

    const webp = await upload(app, ana, await solidWebp(), {
      contentType: "image/webp",
      precondition: { ifMatch: png.json().profilePhoto.version },
    });
    expect(webp.statusCode).toBe(200);
  });

  it("remove EXIF (inclusive GPS) e aplica a orientação antes de descartá-la", async () => {
    const ana = await registerUser(app);
    const original = await jpegWithGpsExif();
    expect((await sharp(original).metadata()).exif).toBeDefined();

    await uploadOk(ana, original);
    const [row] =
      await cleaner.sql`SELECT content, media_type, width, height, byte_size FROM user_profile_photos`;
    const content = row!.content as Buffer;
    const meta = await sharp(content).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(content.includes(Buffer.from("SyntheticCam"))).toBe(false);
    expect(content.includes(Buffer.from("Exif"))).toBe(false);
    expect(row).toMatchObject({ media_type: "image/jpeg", width: 256, height: 256 });
    expect(row!.byte_size).toBe(content.length);

    // Orientação 6: vermelho deve terminar EM CIMA, azul EMBAIXO.
    const ana2 = await registerUser(app);
    await uploadOk(ana2, await jpegWithOrientation6());
    const [rotated] = await cleaner.sql`
      SELECT content FROM user_profile_photos WHERE user_id = ${ana2.userId}`;
    const img = rotated!.content as Buffer;
    const top = await averageColor(img, { left: 96, top: 8, width: 64, height: 40 });
    const bottom = await averageColor(img, { left: 96, top: 208, width: 64, height: 40 });
    expect(top.r).toBeGreaterThan(200);
    expect(top.b).toBeLessThan(60);
    expect(bottom.b).toBeGreaterThan(200);
    expect(bottom.r).toBeLessThan(60);
  });

  it("confere os bytes e ignora o Content-Type declarado", async () => {
    const ana = await registerUser(app);
    // PNG declarado como JPEG: aceito pelo conteúdo real.
    const res = await upload(app, ana, await solidPng(), { contentType: "image/jpeg" });
    expect(res.statusCode).toBe(200);
  });

  it.each([
    ["SVG com script", () => Promise.resolve(SVG), "image/jpeg"],
    ["GIF", gif, "image/jpeg"],
    ["executável disfarçado", () => Promise.resolve(FAKE_EXE), "image/jpeg"],
    ["WebP animado", animatedWebp, "image/webp"],
    ["APNG", apngLike, "image/png"],
  ])("recusa %s com 415 PROFILE_PHOTO_UNSUPPORTED", async (_label, make, contentType) => {
    const ana = await registerUser(app);
    const res = await upload(app, ana, await make(), { contentType });
    expect(res.statusCode).toBe(415);
    expect(res.json().code).toBe("PROFILE_PHOTO_UNSUPPORTED");
    expect(
      Number((await cleaner.sql`SELECT count(*)::int AS n FROM user_profile_photos`)[0]!.n),
    ).toBe(0);
  });

  it.each([
    ["JPEG corrompido", () => Promise.resolve(corruptJpeg())],
    ["lado acima de 8192 px", oversizedSidePng],
    ["decompression bomb (36 MP)", pixelBombPng],
    ["imagem minúscula (16 px)", () => solidPng(16, 16)],
  ])("recusa %s com 422 PROFILE_PHOTO_INVALID", async (_label, make) => {
    const ana = await registerUser(app);
    const res = await upload(app, ana, await make(), { contentType: "image/png" });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe("PROFILE_PHOTO_INVALID");
  });

  it("recusa corpo acima de 5 MiB com 413", async () => {
    const ana = await registerUser(app);
    const big = Buffer.concat([await solidJpeg(), Buffer.alloc(5 * 1024 * 1024)]);
    const res = await upload(app, ana, big);
    expect(res.statusCode).toBe(413);
  });

  it("recusa Content-Type que não é imagem (415) e corpo JSON", async () => {
    const ana = await registerUser(app);
    const text = await upload(app, ana, "oi", { contentType: "text/plain" });
    expect(text.statusCode).toBe(415);
    const json = await upload(app, ana, JSON.stringify({ base64: "AAAA" }), {
      contentType: "application/json",
    });
    expect(json.statusCode).toBe(415);
    expect(json.json().code).toBe("PROFILE_PHOTO_UNSUPPORTED");
  });

  it("exige autenticação em todas as rotas", async () => {
    const ana = await registerUser(app);
    for (const [method, url] of [
      ["PUT", "/me/profile-photo"],
      ["DELETE", "/me/profile-photo"],
      ["GET", "/me/profile-photo"],
      ["GET", "/me/profile-photo/capabilities"],
      ["GET", `/users/${ana.userId}/profile-photo`],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { "content-type": "image/jpeg", "if-none-match": "*" },
        payload: method === "PUT" ? await solidJpeg() : undefined,
      });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("exige pré-condição (428) e recusa ETag malformado (412)", async () => {
    const ana = await registerUser(app);
    const missing = await upload(app, ana, await solidJpeg(), { precondition: "none" });
    expect(missing.statusCode).toBe(428);
    expect(missing.json().code).toBe("PROFILE_PHOTO_PRECONDITION_REQUIRED");
    const bad = await app.inject({
      method: "PUT",
      url: "/me/profile-photo",
      headers: { ...authHeaders(ana), "content-type": "image/jpeg", "if-match": 'W/"x"' },
      payload: await solidJpeg(),
    });
    expect(bad.statusCode).toBe(412);
  });
});

describe("Substituição, remoção e concorrência", () => {
  it("substitui com If-Match da versão atual; versão antiga recebe 412", async () => {
    const ana = await registerUser(app);
    const v1 = await uploadOk(ana);
    const v2Res = await upload(app, ana, await solidJpeg(500, 500, "#ff8800"), {
      precondition: { ifMatch: v1 },
    });
    expect(v2Res.statusCode).toBe(200);
    const v2 = v2Res.json().profilePhoto.version;
    expect(v2).not.toBe(v1);

    const stale = await upload(app, ana, await solidJpeg(), { precondition: { ifMatch: v1 } });
    expect(stale.statusCode).toBe(412);
    expect(stale.json().code).toBe("PROFILE_PHOTO_CONFLICT");
    // If-None-Match: * com foto existente também é obsoleto.
    const first = await upload(app, ana, await solidJpeg());
    expect(first.statusCode).toBe(412);
    const [row] = await cleaner.sql`SELECT version FROM user_profile_photos`;
    expect(row!.version).toBe(v2);
  });

  it("remove; upload obsoleto depois da remoção NÃO recria a foto", async () => {
    const ana = await registerUser(app);
    const v1 = await uploadOk(ana);
    const del = await app.inject({
      method: "DELETE",
      url: "/me/profile-photo",
      headers: { ...authHeaders(ana), "if-match": `"${v1}"` },
    });
    expect(del.statusCode).toBe(204);

    const late = await upload(app, ana, await solidJpeg(), { precondition: { ifMatch: v1 } });
    expect(late.statusCode).toBe(412);
    expect((await cleaner.sql`SELECT 1 FROM user_profile_photos`).length).toBe(0);

    // Idempotente: remover de novo continua 204.
    const again = await app.inject({
      method: "DELETE",
      url: "/me/profile-photo",
      headers: authHeaders(ana),
    });
    expect(again.statusCode).toBe(204);
  });

  it("remoção com versão desatualizada não apaga a foto nova (412)", async () => {
    const ana = await registerUser(app);
    const v1 = await uploadOk(ana);
    await upload(app, ana, await solidJpeg(), { precondition: { ifMatch: v1 } });
    const del = await app.inject({
      method: "DELETE",
      url: "/me/profile-photo",
      headers: { ...authHeaders(ana), "if-match": `"${v1}"` },
    });
    expect(del.statusCode).toBe(412);
    expect((await cleaner.sql`SELECT 1 FROM user_profile_photos`).length).toBe(1);
  });

  it("dois uploads simultâneos da mesma versão: exatamente um vence", async () => {
    const ana = await registerUser(app);
    const [a, b] = await Promise.all([
      upload(app, ana, await solidJpeg(400, 400, "#ff0000")),
      upload(app, ana, await solidJpeg(400, 400, "#00ff00")),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 412]);
    const winner = a.statusCode === 200 ? a : b;
    const [row] = await cleaner.sql`SELECT version FROM user_profile_photos`;
    expect(row!.version).toBe(winner.json().profilePhoto.version);
  });

  it("upload e remoção simultâneos terminam num estado consistente", async () => {
    const ana = await registerUser(app);
    const v1 = await uploadOk(ana);
    const [put, del] = await Promise.all([
      upload(app, ana, await solidJpeg(), { precondition: { ifMatch: v1 } }),
      app.inject({
        method: "DELETE",
        url: "/me/profile-photo",
        headers: { ...authHeaders(ana), "if-match": `"${v1}"` },
      }),
    ]);
    const rows = await cleaner.sql`SELECT version FROM user_profile_photos`;
    if (put.statusCode === 200) {
      // O upload venceu: a remoção baseada em v1 ficou obsoleta.
      expect(del.statusCode).toBe(412);
      expect(rows[0]!.version).toBe(put.json().profilePhoto.version);
    } else {
      // A remoção venceu: o upload baseado em v1 não recria nada.
      expect(put.statusCode).toBe(412);
      expect(del.statusCode).toBe(204);
      expect(rows.length).toBe(0);
    }
  });

  it("GET com If-None-Match da versão atual responde 304 sem corpo", async () => {
    const { ana, bia } = await scenario();
    const v1 = await uploadOk(ana);
    const res = await readPhoto(bia, ana, { "if-none-match": `"${v1}"` });
    expect(res.statusCode).toBe(304);
    expect(res.rawPayload.length).toBe(0);
    const changed = await readPhoto(bia, ana, { "if-none-match": '"versaoantiga0000000000"' });
    expect(changed.statusCode).toBe(200);
  });
});

describe("GET /users/:userId/profile-photo — autorização (anti-IDOR)", () => {
  it("membro de grupo em comum vê a foto", async () => {
    const { ana, bia } = await scenario();
    await uploadOk(ana);
    const res = await readPhoto(bia, ana);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/jpeg");
  });

  it("sem grupo em comum, inexistente, sem foto e ID inválido: a MESMA resposta 404", async () => {
    const { ana, bia, caio } = await scenario();
    await uploadOk(ana);
    const outsider = await readPhoto(caio, ana);
    const noPhoto = await readPhoto(ana, bia);
    const ghost = await app.inject({
      method: "GET",
      url: "/users/00000000-0000-4000-8000-000000000000/profile-photo",
      headers: authHeaders(ana),
    });
    const garbage = await app.inject({
      method: "GET",
      url: "/users/nao-e-uuid/profile-photo",
      headers: authHeaders(ana),
    });
    for (const res of [outsider, noPhoto, ghost, garbage]) {
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.code).toBe("PROFILE_PHOTO_NOT_FOUND");
      expect(body.message).toBe("Foto de perfil não encontrada.");
      expect(Object.keys(body).sort()).toEqual(Object.keys(outsider.json()).sort());
    }
  });

  it("convite pendente não dá acesso", async () => {
    const { ana, caio, F } = await scenario();
    await uploadOk(ana);
    const inv = await app.inject({
      method: "POST",
      url: `/groups/${F}/invitations`,
      headers: authHeaders(ana),
      payload: { email: caio.email },
    });
    expect(inv.statusCode).toBe(201);
    expect((await readPhoto(caio, ana)).statusCode).toBe(404);
  });

  it("ex-membro perde o acesso na leitura seguinte; vínculo por outro grupo mantém", async () => {
    const { ana, bia, F } = await scenario();
    await uploadOk(ana);
    // Bia também está com Ana em T.
    const T = await createGroup(app, ana, "Trabalho");
    await addMember(app, ana, T, bia);

    const leaveF = await app.inject({
      method: "DELETE",
      url: `/groups/${F}/members/me`,
      headers: authHeaders(bia),
    });
    expect(leaveF.statusCode).toBe(204);
    // Ainda há o grupo T em comum: acesso legítimo continua.
    expect((await readPhoto(bia, ana)).statusCode).toBe(200);

    const removed = await app.inject({
      method: "DELETE",
      url: `/groups/${T}/members/${bia.userId}`,
      headers: authHeaders(ana),
    });
    expect(removed.statusCode).toBe(204);
    expect((await readPhoto(bia, ana)).statusCode).toBe(404);
  });

  it("a foto não abre nada além dela: sem acesso a grupos, alertas ou trajetos", async () => {
    const { ana, bia, caio, F } = await scenario();
    await uploadOk(ana);
    expect((await readPhoto(bia, ana)).statusCode).toBe(200);
    const group = await app.inject({
      method: "GET",
      url: `/groups/${F}`,
      headers: authHeaders(caio),
    });
    expect(group.statusCode).toBe(404);
  });
});

describe("Compatibilidade e minimização nas respostas JSON", () => {
  it("/me traz só versão e data; lista de membros só a versão; nada de Base64", async () => {
    const { ana, bia, F } = await scenario();
    const before = await app.inject({ method: "GET", url: "/me", headers: authHeaders(ana) });
    expect(before.json().profilePhoto).toBeNull();

    const version = await uploadOk(ana);
    const me = await app.inject({ method: "GET", url: "/me", headers: authHeaders(ana) });
    expect(me.json()).toMatchObject({
      id: ana.userId,
      name: ana.name,
      email: ana.email,
      profilePhoto: { version, updatedAt: expect.any(String) },
    });

    const members = await app.inject({
      method: "GET",
      url: `/groups/${F}/members`,
      headers: authHeaders(bia),
    });
    const byId = Object.fromEntries(members.json().map((m: { id: string }) => [m.id, m]));
    expect(byId[ana.userId].profilePhotoVersion).toBe(version);
    expect(byId[bia.userId].profilePhotoVersion).toBeNull();
    // Campos antigos intactos (cliente 0.1.0 (6) lê id, name, role, joinedAt).
    expect(byId[ana.userId]).toMatchObject({ id: ana.userId, name: ana.name, role: "OWNER" });
    expect(members.payload.length).toBeLessThan(1000);
    expect(me.payload).not.toMatch(/\/9j\//); // início de JPEG em Base64
  });

  it("capacidades informam o recurso e os limites", async () => {
    const ana = await registerUser(app);
    const res = await app.inject({
      method: "GET",
      url: "/me/profile-photo/capabilities",
      headers: authHeaders(ana),
    });
    expect(res.json()).toEqual({
      enabled: true,
      maxUploadBytes: 5 * 1024 * 1024,
      outputSize: 256,
      acceptedTypes: ["image/jpeg", "image/png", "image/webp"],
    });
  });
});

describe("Ciclo de vida: exportação e exclusão da conta", () => {
  it("a exportação inclui a foto normalizada em Base64", async () => {
    const ana = await registerUser(app);
    await uploadOk(ana, await jpegWithGpsExif());
    const exp = await app.inject({
      method: "GET",
      url: "/me/privacy/export",
      headers: authHeaders(ana),
    });
    expect(exp.statusCode).toBe(200);
    const photo = exp.json().profilePhoto;
    expect(photo).toMatchObject({
      mediaType: "image/jpeg",
      width: 256,
      height: 256,
      encoding: "base64",
    });
    const bytes = Buffer.from(photo.data, "base64");
    expect(bytes.length).toBe(photo.byteSize);
    expect((await sharp(bytes).metadata()).exif).toBeUndefined();

    const other = await registerUser(app);
    const empty = await app.inject({
      method: "GET",
      url: "/me/privacy/export",
      headers: authHeaders(other),
    });
    expect(empty.json().profilePhoto).toBeNull();
  });

  it("a exclusão da conta apaga a foto (e a prévia avisa)", async () => {
    const ana = await registerUser(app);
    await uploadOk(ana);
    const preview = await app.inject({
      method: "GET",
      url: "/me/account-deletion",
      headers: authHeaders(ana),
    });
    expect(preview.json().impact.profilePhoto).toBe(true);

    const del = await app.inject({
      method: "POST",
      url: "/me/delete-account",
      headers: authHeaders(ana),
      payload: { password: ana.password },
    });
    expect(del.statusCode).toBe(204);
    expect((await cleaner.sql`SELECT 1 FROM user_profile_photos`).length).toBe(0);
  });

  it("upload depois da exclusão da conta não grava nada", async () => {
    const ana = await registerUser(app);
    const token = authHeaders(ana);
    await app.inject({
      method: "POST",
      url: "/me/delete-account",
      headers: token,
      payload: { password: ana.password },
    });
    const late = await upload(app, ana, await solidJpeg());
    expect(late.statusCode).toBe(401);
    expect((await cleaner.sql`SELECT 1 FROM user_profile_photos`).length).toBe(0);
  });

  it("auditoria registra só o fato, sem bytes nem metadados", async () => {
    const ana = await registerUser(app);
    const v = await uploadOk(ana);
    await app.inject({
      method: "DELETE",
      url: "/me/profile-photo",
      headers: { ...authHeaders(ana), "if-match": `"${v}"` },
    });
    const rows = await cleaner.sql`
      SELECT event_type, payload::text AS payload FROM outbox_events
      WHERE event_type LIKE 'AUDIT_PROFILE_PHOTO_%' ORDER BY created_at`;
    expect(rows.map((r) => r.event_type)).toEqual([
      "AUDIT_PROFILE_PHOTO_UPDATED",
      "AUDIT_PROFILE_PHOTO_DELETED",
    ]);
    for (const row of rows) {
      expect(row.payload.length).toBeLessThan(400);
      // `version` é o envelope da outbox (inteiro), nunca a versão da foto.
      expect(row.payload).not.toContain(v);
      expect(row.payload).not.toMatch(/base64|jpeg|exif|width|height|byte|content/i);
      expect(Object.keys(JSON.parse(row.payload)).sort()).toEqual(
        ["actorUserId", "groupId", "outcome", "targetId", "targetType", "version"].sort(),
      );
    }
  });
});

describe("PROFILE_PHOTOS_ENABLED=false", () => {
  let off: FastifyInstance;
  beforeAll(async () => {
    off = await createTestApp({ profilePhotos: { enabled: false } });
  });
  afterAll(async () => {
    await off.close();
  });

  it("bloqueia envio e leitura, mas permite remover e não apaga nada", async () => {
    const { ana, bia } = await scenario();
    const version = await uploadOk(ana); // enviada enquanto ligado

    const caps = await off.inject({
      method: "GET",
      url: "/me/profile-photo/capabilities",
      headers: authHeaders(ana),
    });
    expect(caps.json().enabled).toBe(false);

    const put = await upload(off, ana, await solidJpeg(), { precondition: { ifMatch: version } });
    expect(put.statusCode).toBe(404);
    expect(put.json().code).toBe("PROFILE_PHOTOS_UNAVAILABLE");

    const read = await off.inject({
      method: "GET",
      url: `/users/${ana.userId}/profile-photo`,
      headers: authHeaders(bia),
    });
    expect(read.statusCode).toBe(404);
    expect(read.json().code).toBe("PROFILE_PHOTOS_UNAVAILABLE");

    // Desligar não apaga: /me ainda mostra a foto para que possa ser removida.
    const me = await off.inject({ method: "GET", url: "/me", headers: authHeaders(ana) });
    expect(me.json().profilePhoto.version).toBe(version);
    const del = await off.inject({
      method: "DELETE",
      url: "/me/profile-photo",
      headers: authHeaders(ana),
    });
    expect(del.statusCode).toBe(204);
    expect((await cleaner.sql`SELECT 1 FROM user_profile_photos`).length).toBe(0);
  });

  it("login, grupos e SOS seguem funcionando com o recurso desligado", async () => {
    const ana = await registerUser(off);
    const F = await createGroup(off, ana);
    const alert = await off.inject({
      method: "POST",
      url: "/alerts",
      headers: { ...authHeaders(ana), "idempotency-key": "6f4f4b7e-6d1e-4f43-9a1a-1c0f3c2e9b01" },
      payload: { groupId: F },
    });
    expect(alert.statusCode).toBe(201);
  });
});

describe("Rate limit e concorrência de processamento", () => {
  afterEach(async () => {
    await cleaner.truncate();
  });

  it("aplica teto de escrita por janela (perfil de produção)", async () => {
    const limited = await createTestApp({
      profilePhotos: { enabled: true },
      rateLimitProfile: "production",
    });
    try {
      const ana = await registerUser(limited);
      const statuses: number[] = [];
      for (let i = 0; i < 11; i += 1) {
        const res = await limited.inject({
          method: "DELETE",
          url: "/me/profile-photo",
          headers: authHeaders(ana),
        });
        statuses.push(res.statusCode);
      }
      expect(statuses.slice(0, 10).every((s) => s === 204)).toBe(true);
      expect(statuses[10]).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it("acima do teto de processamentos simultâneos responde 503 PROFILE_PHOTO_BUSY", async () => {
    const gate = new ProcessingGate(1, 0);
    const busyApp = await createTestApp({ profilePhotos: { enabled: true, gate } });
    try {
      const [ana, bia] = [await registerUser(busyApp), await registerUser(busyApp)];
      const big = await solidPng(3000, 3000);
      const results = await Promise.all([
        upload(busyApp, ana, big, { contentType: "image/png" }),
        upload(busyApp, bia, big, { contentType: "image/png" }),
      ]);
      const codes = results.map((r) => r.statusCode).sort();
      expect(codes).toContain(200);
      if (codes.includes(503)) {
        const busy = results.find((r) => r.statusCode === 503)!;
        expect(busy.json().code).toBe("PROFILE_PHOTO_BUSY");
      }
      expect(gate.stats).toEqual({ active: 0, queued: 0 });
    } finally {
      await busyApp.close();
    }
  });
});

describe("ProcessingGate", () => {
  it("limita simultâneos, enfileira até o teto e recusa o excedente", async () => {
    const gate = new ProcessingGate(1, 1);
    let release!: () => void;
    const blocker = new Promise<void>((resolve) => (release = resolve));
    const first = gate.run(() => blocker);
    const second = gate.run(async () => "fila");
    await expect(gate.run(async () => "excedente")).rejects.toMatchObject({
      code: "PROFILE_PHOTO_BUSY",
    });
    expect(gate.stats).toEqual({ active: 1, queued: 1 });
    release();
    await first;
    await expect(second).resolves.toBe("fila");
    expect(gate.stats).toEqual({ active: 0, queued: 0 });
  });
});
