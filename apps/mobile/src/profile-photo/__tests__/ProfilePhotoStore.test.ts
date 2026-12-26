import {
  HARD_TTL_MS,
  MAX_CONCURRENT_DOWNLOADS,
  MAX_ENTRIES,
  ProfilePhotoStore,
  RETRY_AFTER_FAILURE_MS,
  SOFT_TTL_MS,
} from "../ProfilePhotoStore";
import { PhotoTransportError, type DownloadResult } from "../photo-transport";

/** URIs SINTÉTICOS — nenhuma foto real. */
const uri = (label: string) => `data:image/jpeg;base64,/9j/${label}`;

interface Pending {
  userId: string;
  known: string | null;
  signal?: AbortSignal;
  resolve: (result: DownloadResult) => void;
  reject: (error: Error) => void;
}

function setup() {
  let now = 1_000_000;
  const store = new ProfilePhotoStore(() => now);
  const pending: Pending[] = [];
  const api = {
    downloadProfilePhoto: jest.fn(
      (userId: string, known: string | null, signal?: AbortSignal) =>
        new Promise<DownloadResult>((resolve, reject) => {
          pending.push({ userId, known, signal, resolve, reject });
        }),
    ),
  };
  return {
    store,
    api,
    pending,
    advance: (ms: number) => {
      now += ms;
    },
    signIn: (account = "conta-a") => {
      store.configure(account, api);
      store.setEnabled(account, true);
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ProfilePhotoStore (ADR 0022)", () => {
  it("baixa uma vez e devolve do cache sem novo pedido enquanto está fresco", async () => {
    const { store, api, pending, signIn } = setup();
    signIn();
    store.ensure("bia");
    store.ensure("bia"); // repetido (ex.: ponto novo de GPS): nada novo
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(1);
    pending[0]!.resolve({ status: 200, dataUri: uri("bia1"), version: "v".repeat(22) });
    await flush();
    expect(store.get("bia")).toBe(uri("bia1"));
    store.ensure("bia");
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(1);
  });

  it("recurso desligado: não pede nada e devolve null (iniciais)", () => {
    const { store, api } = setup();
    store.configure("conta-a", api);
    store.setEnabled("conta-a", false);
    store.ensure("bia");
    expect(api.downloadProfilePhoto).not.toHaveBeenCalled();
    expect(store.get("bia")).toBeNull();
    expect(store.capabilityState()).toBe("disabled");
  });

  it("antes da resposta de capacidades o estado é 'unknown' e nada é pedido", () => {
    const { store, api } = setup();
    store.configure("conta-a", api);
    expect(store.capabilityState()).toBe("unknown");
    store.ensure("bia");
    expect(api.downloadProfilePhoto).not.toHaveBeenCalled();
  });

  it("troca de conta: limpa o cache, aborta o pedido e descarta a resposta atrasada", async () => {
    const { store, api, pending, signIn } = setup();
    signIn("conta-a");
    store.ensure("bia");
    const first = pending[0]!;
    signIn("conta-b");
    expect(first.signal?.aborted).toBe(true);
    // A resposta da conta A chega depois da troca: ignorada.
    first.resolve({ status: 200, dataUri: uri("vazou"), version: null });
    await flush();
    expect(store.get("bia")).toBeNull();
    expect(store.stats().entries).toBe(0);
    // A conta B pede de novo, por conta própria.
    store.ensure("bia");
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(2);
  });

  it("logout (reset) remove fotos já exibidas", async () => {
    const { store, pending, signIn } = setup();
    signIn();
    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: null });
    await flush();
    expect(store.get("bia")).not.toBeNull();
    store.configure(null, null);
    expect(store.get("bia")).toBeNull();
    expect(store.stats()).toEqual({ entries: 0, bytes: 0, inflight: 0, queued: 0 });
  });

  it("404 (saiu do grupo / foto removida) tira a foto na hora", async () => {
    const { store, pending, signIn, advance } = setup();
    signIn();
    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: "a".repeat(22) });
    await flush();
    advance(SOFT_TTL_MS + 1);
    store.ensure("bia");
    expect(pending[1]!.known).toBe("a".repeat(22)); // revalida com If-None-Match
    pending[1]!.resolve({ status: 404 });
    await flush();
    expect(store.get("bia")).toBeNull();
  });

  it("304 renova a confirmação sem baixar a imagem de novo", async () => {
    const { store, pending, signIn, advance } = setup();
    signIn();
    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: "a".repeat(22) });
    await flush();
    advance(SOFT_TTL_MS + 1);
    store.ensure("bia");
    pending[1]!.resolve({ status: 304 });
    await flush();
    advance(HARD_TTL_MS - 1000);
    expect(store.get("bia")).toBe(uri("bia"));
  });

  it("sem conseguir revalidar até o prazo máximo: volta às iniciais", async () => {
    const { store, pending, signIn, advance } = setup();
    signIn();
    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: null });
    await flush();
    advance(SOFT_TTL_MS + 1);
    store.ensure("bia");
    pending[1]!.reject(new PhotoTransportError("network"));
    await flush();
    // Falha de rede mantém a foto (dentro do prazo)…
    expect(store.get("bia")).toBe(uri("bia"));
    // …mas não para sempre.
    advance(HARD_TTL_MS);
    expect(store.get("bia")).toBeNull();
  });

  it("falha de rede espera antes de tentar de novo (sem rajadas)", async () => {
    const { store, api, pending, signIn, advance } = setup();
    signIn();
    store.ensure("bia");
    pending[0]!.reject(new PhotoTransportError("network"));
    await flush();
    store.ensure("bia");
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(1);
    advance(RETRY_AFTER_FAILURE_MS + 1);
    store.ensure("bia");
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(2);
  });

  it("mudança de participação em grupos força reconfirmação", async () => {
    const { store, api, pending, signIn } = setup();
    signIn();
    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: "a".repeat(22) });
    await flush();
    store.invalidateAll();
    store.ensure("bia");
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(2);
  });

  it("mudança de grupo reconfirma JÁ quem está na tela (Codex P2), sem esperar o ciclo", async () => {
    const { store, api, pending, signIn } = setup();
    signIn();
    store.ensure("bia");
    store.ensure("caio");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: "a".repeat(22) });
    pending[1]!.resolve({ status: 200, dataUri: uri("caio"), version: "c".repeat(22) });
    await flush();
    store.subscribe("bia", jest.fn()); // só Bia está na tela
    store.invalidateAll();
    // Sem nenhum ensure() manual: o pedido de Bia sai na hora; o de Caio não.
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(3);
    expect(api.downloadProfilePhoto.mock.calls[2]![0]).toBe("bia");
    pending[2]!.resolve({ status: 404 });
    await flush();
    expect(store.get("bia")).toBeNull();
  });

  it("resposta de pedido autorizado ANTES da mudança de grupo não reconfirma; checa de novo (Codex P2)", async () => {
    const { store, api, pending, signIn, advance } = setup();
    signIn();
    store.subscribe("bia", jest.fn());
    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: "a".repeat(22) });
    await flush();
    advance(SOFT_TTL_MS + 1);
    store.ensure("bia"); // revalidação periódica em andamento…
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(2);
    store.invalidateAll(); // …quando a participação muda
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(2); // um pedido por vez
    pending[1]!.resolve({ status: 304 }); // resposta antiga: não vale
    await flush();
    // Uma checagem nova sai na hora, com a participação atual.
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(3);
    pending[2]!.resolve({ status: 404 });
    await flush();
    expect(store.get("bia")).toBeNull();
  });

  it("200 antigo depois da mudança de grupo também não substitui a reconfirmação", async () => {
    const { store, api, pending, signIn } = setup();
    signIn();
    store.subscribe("bia", jest.fn());
    store.ensure("bia");
    store.invalidateAll();
    pending[0]!.resolve({ status: 200, dataUri: uri("antes"), version: "a".repeat(22) });
    await flush();
    expect(store.get("bia")).toBeNull();
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(2);
  });

  it("dica null (sem foto) evita o pedido; versão nova da dica revalida", async () => {
    const { store, api, pending, signIn } = setup();
    signIn();
    store.hint("caio", null);
    store.ensure("caio");
    expect(api.downloadProfilePhoto).not.toHaveBeenCalled();

    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: "a".repeat(22) });
    await flush();
    store.hint("bia", "a".repeat(22));
    store.ensure("bia");
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(1);
    store.hint("bia", "b".repeat(22));
    // A foto antiga continua visível enquanto a nova chega (sem piscar).
    expect(store.get("bia")).toBe(uri("bia"));
    store.ensure("bia");
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(2);
  });

  it(`no máximo ${MAX_CONCURRENT_DOWNLOADS} downloads simultâneos; o resto espera na fila`, async () => {
    const { store, api, pending, signIn } = setup();
    signIn();
    for (let i = 0; i < 6; i += 1) store.ensure(`p${i}`);
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(MAX_CONCURRENT_DOWNLOADS);
    expect(store.stats().queued).toBe(6 - MAX_CONCURRENT_DOWNLOADS);
    pending[0]!.resolve({ status: 404 });
    await flush();
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(MAX_CONCURRENT_DOWNLOADS + 1);
  });

  it(`limite de ${MAX_ENTRIES} pessoas: a menos usada sai`, () => {
    const { store, signIn } = setup();
    signIn("eu");
    // `setOwn` só vale para a própria conta; a dica preenche entradas leves.
    for (let i = 0; i < MAX_ENTRIES + 5; i += 1) store.hint(`p${i}`, null);
    expect(store.stats().entries).toBe(MAX_ENTRIES);
  });

  it("setOwn/removeOwn só alteram a própria conta", () => {
    const { store, signIn } = setup();
    signIn("eu");
    store.setOwn("outra-pessoa", uri("x"), "v".repeat(22));
    expect(store.get("outra-pessoa")).toBeNull();
    store.setOwn("eu", uri("eu"), "v".repeat(22));
    expect(store.get("eu")).toBe(uri("eu"));
    store.removeOwn("eu");
    expect(store.get("eu")).toBeNull();
  });

  it("uma foto removida não volta por uma resposta antiga já em andamento", async () => {
    const { store, pending, signIn } = setup();
    signIn("eu");
    store.ensure("eu");
    store.removeOwn("eu");
    // O download começou ANTES da remoção e chega depois com a foto antiga.
    pending[0]!.resolve({ status: 200, dataUri: uri("antiga"), version: "a".repeat(22) });
    await flush();
    expect(store.get("eu")).toBeNull();
  });

  it("uma troca não é desfeita por um download antigo que chega depois", async () => {
    const { store, pending, signIn } = setup();
    signIn("eu");
    store.ensure("eu");
    store.setOwn("eu", uri("nova"), "n".repeat(22));
    pending[0]!.resolve({ status: 200, dataUri: uri("antiga"), version: "a".repeat(22) });
    await flush();
    expect(store.get("eu")).toBe(uri("nova"));
  });

  it("prazo máximo vencido: a verificação periódica avisa a tela (iniciais)", async () => {
    const { store, pending, signIn, advance } = setup();
    signIn();
    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: null });
    await flush();
    const listener = jest.fn();
    store.subscribe("bia", listener);
    advance(HARD_TTL_MS + 1);
    store.ensure("bia");
    expect(listener).toHaveBeenCalled();
    expect(store.get("bia")).toBeNull();
  });

  it("dica 'sem foto' mais velha que a foto em cache não a apaga: só revalida", async () => {
    const { store, api, pending, signIn } = setup();
    signIn("eu");
    store.setOwn("eu", uri("nova"), "n".repeat(22));
    store.hint("eu", null);
    expect(store.get("eu")).toBe(uri("nova"));
    store.ensure("eu");
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(1);
    pending[0]!.resolve({ status: 404 });
    await flush();
    expect(store.get("eu")).toBeNull();
  });

  it("prazo máximo vencido avisa a tela NO prazo, sem esperar a checagem periódica (Codex P2)", async () => {
    jest.useFakeTimers();
    try {
      let now = 5_000_000;
      const store = new ProfilePhotoStore(() => now);
      const api = {
        downloadProfilePhoto: jest.fn(async () => ({
          status: 200 as const,
          dataUri: uri("bia"),
          version: null,
        })),
      };
      store.configure("eu", api);
      store.setEnabled("eu", true);
      store.ensure("bia");
      await Promise.resolve();
      await Promise.resolve();
      expect(store.get("bia")).toBe(uri("bia"));
      const listener = jest.fn();
      store.subscribe("bia", listener);
      // Nenhum ensure() depois disto: só o relógio anda.
      now += HARD_TTL_MS - 1000;
      jest.advanceTimersByTime(HARD_TTL_MS - 1000);
      expect(listener).not.toHaveBeenCalled();
      now += 1001;
      jest.advanceTimersByTime(1001);
      expect(listener).toHaveBeenCalled();
      expect(store.get("bia")).toBeNull();
      store.configure(null, null);
    } finally {
      jest.useRealTimers();
    }
  });

  it("notifica assinantes quando a foto chega", async () => {
    const { store, pending, signIn } = setup();
    signIn();
    const listener = jest.fn();
    store.subscribe("bia", listener);
    store.ensure("bia");
    pending[0]!.resolve({ status: 200, dataUri: uri("bia"), version: null });
    await flush();
    expect(listener).toHaveBeenCalled();
  });
});
