import { createApiClient } from "../../lib/api";
import { fakeJwt } from "../../test-utils/fakeJwt";
import {
  PhotoTransportError,
  setPhotoTransportForTests,
  xhrPhotoTransport,
} from "../photo-transport";

/**
 * Codex P2 (PR #68): um pedido cancelado antes de sair (ex.: durante a
 * renovação do token) não pode chegar a `xhr.send()` — uma troca de foto
 * cancelada ainda alteraria a foto no servidor.
 */
class FakeXhr {
  static instances: FakeXhr[] = [];
  static nextStatus: number[] = [];
  status = 0;
  responseType = "";
  timeout = 0;
  responseText = "";
  response: unknown = null;
  upload: { onprogress: unknown } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  open = jest.fn();
  setRequestHeader = jest.fn();
  abort = jest.fn();
  getResponseHeader = jest.fn(() => null);
  send = jest.fn(() => {
    this.status = FakeXhr.nextStatus.shift() ?? 200;
    this.responseText = JSON.stringify({ code: "UNAUTHORIZED" });
    queueMicrotask(() => this.onload?.());
  });
  constructor() {
    FakeXhr.instances.push(this);
  }
}

const originalXhr = globalThis.XMLHttpRequest;
beforeEach(() => {
  FakeXhr.instances = [];
  FakeXhr.nextStatus = [];
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  setPhotoTransportForTests(null);
});
afterEach(() => {
  globalThis.XMLHttpRequest = originalXhr;
});

const ME = "00000000-0000-4000-8000-000000000001";

describe("transporte binário — sinal já cancelado", () => {
  it("upload com sinal cancelado: rejeita como 'aborted' e não envia nada", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      xhrPhotoTransport.upload({
        url: "https://api.test/me/profile-photo",
        headers: {},
        body: new Uint8Array([1, 2, 3]),
        signal: controller.signal,
      }),
    ).rejects.toEqual(new PhotoTransportError("aborted"));
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it("download com sinal cancelado: também não abre conexão", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      xhrPhotoTransport.download({
        url: "https://api.test/x",
        headers: {},
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(PhotoTransportError);
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it("401 → cancelado durante a renovação do token → a nova tentativa NÃO é enviada", async () => {
    FakeXhr.nextStatus = [401];
    const controller = new AbortController();
    const api = createApiClient({
      getAccessToken: () => fakeJwt(ME),
      refreshAccessToken: async () => {
        controller.abort(); // a pessoa saiu da tela / cancelou enquanto renovava
        return fakeJwt(ME);
      },
    });
    await expect(
      api.uploadProfilePhoto(new Uint8Array([1]), "create", { signal: controller.signal }),
    ).rejects.toBeInstanceOf(PhotoTransportError);
    const sends = FakeXhr.instances.reduce((n, x) => n + x.send.mock.calls.length, 0);
    expect(sends).toBe(1); // só o primeiro pedido (401)
  });
});
