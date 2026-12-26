import { ApiError, createApiClient } from "../api";
import { fakeJwt } from "../../test-utils/fakeJwt";
import {
  PhotoTransportError,
  setPhotoTransportForTests,
  type PhotoTransport,
} from "../../profile-photo/photo-transport";

/** UUIDs SINTÉTICOS por apelido. */
const IDS: Record<string, string> = {
  eu: "00000000-0000-4000-8000-000000000001",
  outra: "00000000-0000-4000-8000-000000000002",
};

/** JWT SINTÉTICO (só o `sub` importa ao cliente; assinatura irrelevante). */
function jwt(alias: string): string {
  return fakeJwt(IDS[alias] ?? alias);
}

function fakeTransport(overrides: Partial<PhotoTransport> = {}) {
  const transport = {
    download: jest.fn(async () => ({ status: 404 })),
    upload: jest.fn(async () => ({
      status: 200,
      body: { profilePhoto: { version: "v".repeat(22), updatedAt: "2026-12-26T12:00:00Z" } },
    })),
    ...overrides,
  } as unknown as jest.Mocked<PhotoTransport>;
  setPhotoTransportForTests(transport);
  return transport;
}

afterEach(() => setPhotoTransportForTests(null));

describe("Cliente — foto de perfil (ADR 0022)", () => {
  it("upload da primeira foto: If-None-Match: *, JPEG e Authorization", async () => {
    const transport = fakeTransport();
    const api = createApiClient({
      getAccessToken: () => jwt("eu"),
      refreshAccessToken: async () => null,
    });
    const bytes = new Uint8Array([0xff, 0xd8, 0xff]);
    const summary = await api.uploadProfilePhoto(bytes, "create");
    expect(summary.version).toBe("v".repeat(22));
    const call = transport.upload.mock.calls[0]![0];
    expect(call.url).toMatch(/\/me\/profile-photo$/);
    expect(call.headers).toMatchObject({
      Authorization: `Bearer ${jwt("eu")}`,
      "Content-Type": "image/jpeg",
      "If-None-Match": "*",
    });
    expect(call.headers["If-Match"]).toBeUndefined();
    expect(call.body).toBe(bytes);
  });

  it("troca: If-Match com a versão conhecida", async () => {
    const transport = fakeTransport();
    const api = createApiClient({
      getAccessToken: () => jwt("eu"),
      refreshAccessToken: async () => null,
    });
    await api.uploadProfilePhoto(new Uint8Array([1]), { replace: "a".repeat(22) });
    expect(transport.upload.mock.calls[0]![0].headers["If-Match"]).toBe(`"${"a".repeat(22)}"`);
  });

  it("erro do servidor vira ApiError com o código (traduzível)", async () => {
    fakeTransport({
      upload: jest.fn(async () => ({ status: 412, body: { code: "PROFILE_PHOTO_CONFLICT" } })),
    });
    const api = createApiClient({
      getAccessToken: () => jwt("eu"),
      refreshAccessToken: async () => null,
    });
    await expect(api.uploadProfilePhoto(new Uint8Array([1]), "create")).rejects.toMatchObject({
      code: "PROFILE_PHOTO_CONFLICT",
      status: 412,
    });
  });

  it("falha de rede vira NETWORK; cancelamento continua sendo cancelamento", async () => {
    fakeTransport({
      upload: jest.fn(async () => Promise.reject(new PhotoTransportError("network"))),
    });
    const api = createApiClient({
      getAccessToken: () => jwt("eu"),
      refreshAccessToken: async () => null,
    });
    await expect(api.uploadProfilePhoto(new Uint8Array([1]), "create")).rejects.toBeInstanceOf(
      ApiError,
    );

    fakeTransport({
      upload: jest.fn(async () => Promise.reject(new PhotoTransportError("aborted"))),
    });
    await expect(api.uploadProfilePhoto(new Uint8Array([1]), "create")).rejects.toBeInstanceOf(
      PhotoTransportError,
    );
  });

  it("401: renova e repete UMA vez pela mesma conta", async () => {
    const transport = fakeTransport({
      download: jest
        .fn()
        .mockResolvedValueOnce({ status: 401 })
        .mockResolvedValueOnce({ status: 304 }),
    });
    const api = createApiClient({
      getAccessToken: () => jwt("eu"),
      refreshAccessToken: async () => jwt("eu") + "x",
    });
    const result = await api.downloadProfilePhoto("bia", "a".repeat(22));
    expect(result.status).toBe(304);
    expect(transport.download).toHaveBeenCalledTimes(2);
    expect(transport.download.mock.calls[0]![0].headers["If-None-Match"]).toBe(
      `"${"a".repeat(22)}"`,
    );
  });

  it("401 com renovação para OUTRA conta: não repete (nunca pede com a conta errada)", async () => {
    const transport = fakeTransport({ download: jest.fn(async () => ({ status: 401 })) });
    const api = createApiClient({
      getAccessToken: () => jwt("eu"),
      refreshAccessToken: async () => jwt("outra"),
    });
    const result = await api.downloadProfilePhoto("bia", null);
    expect(result.status).toBe(401);
    expect(transport.download).toHaveBeenCalledTimes(1);
  });

  it("download usa o id codificado na URL e não envia If-None-Match sem versão", async () => {
    const transport = fakeTransport();
    const api = createApiClient({
      getAccessToken: () => jwt("eu"),
      refreshAccessToken: async () => null,
    });
    await api.downloadProfilePhoto("a/b", null);
    const call = transport.download.mock.calls[0]![0];
    expect(call.url).toMatch(/\/users\/a%2Fb\/profile-photo$/);
    expect(call.headers["If-None-Match"]).toBeUndefined();
  });
});
