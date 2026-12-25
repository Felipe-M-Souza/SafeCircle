import { ApiError, type DeviceStatusStart } from "../../lib/api";
import { createMockApi } from "../../test-utils/renderWithAuth";
import type { BatterySnapshot } from "../battery";
import {
  getDeviceStatusController,
  reconcileRevocations,
  resetDeviceStatusRegistry,
  revokeAllDeviceStatusForThisDevice,
  stopAllDeviceStatus,
  type DeviceStatusDeps,
} from "../DeviceStatusController";
import {
  LEDGER_SLOT_COUNT,
  ledgerSlotKeyFor,
  revocationLedger,
  type LedgerStorage,
  type Revocation,
} from "../revocation-ledger";

/**
 * Isolamento de contas na revogação (Codex P2). A identidade (conta e sessão)
 * de uma revogação é capturada quando ela COMEÇA e nunca muda: se outra conta
 * entrar enquanto o registro carrega ou grava, nada da conta A é registrado,
 * enviado ou confirmado pela conta B, e a intenção de A fica gravada para A
 * reenviar quando voltar.
 */

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SA = "5a5a5a5a-0000-4000-8000-00000000000a";
const SA2 = "5a5a5a5a-0000-4000-8000-0000000000a2";
const SB = "5b5b5b5b-0000-4000-8000-00000000000b";
const S1 = "0f0f0f0f-0000-4000-8000-000000000001";
const S2 = "0f0f0f0f-0000-4000-8000-000000000002";
const S3 = "0f0f0f0f-0000-4000-8000-000000000003";

// ------------------------------------------------------------------
// Armazenamento do registro: leituras e gravações que o teste segura ou faz
// falhar.
// ------------------------------------------------------------------
const disk = new Map<string, string>();
const held: Array<() => void> = [];
let holdReads = false;
let holdWrites = false;
let failWrites = false;

function gate<T>(hold: boolean, run: () => T): Promise<T> {
  if (!hold) return Promise.resolve(run());
  return new Promise<T>((resolve) => held.push(() => resolve(run())));
}

const storage: LedgerStorage = {
  getItem: (key) => gate(holdReads, () => disk.get(key) ?? null),
  setItem: (key, value) =>
    failWrites
      ? Promise.reject(new Error("armazenamento indisponível"))
      : gate(holdWrites, () => {
          disk.set(key, value);
        }),
  deleteItem: (key) =>
    failWrites
      ? Promise.reject(new Error("armazenamento indisponível"))
      : gate(holdWrites, () => {
          disk.delete(key);
        }),
};

async function flush() {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

/** Libera tudo que estava segurado (e o que for pedido em seguida). */
async function release() {
  holdReads = false;
  holdWrites = false;
  while (held.length) {
    held.shift()!();
    await flush();
  }
  await flush();
}

/** O que está gravado no aparelho para a conta. */
function storedFor(userId: string): Revocation[] {
  const entries: Revocation[] = [];
  for (let slot = 0; slot < LEDGER_SLOT_COUNT; slot += 1) {
    const raw = disk.get(ledgerSlotKeyFor(userId, slot));
    if (raw) entries.push(...(JSON.parse(raw) as Revocation[]));
  }
  return entries;
}

// ------------------------------------------------------------------
// Servidor simulado: cada chamada registra com que conta (token) saiu.
// ------------------------------------------------------------------
/** Conta cujo token o cliente HTTP usa agora. */
let auth: string | null = A;
interface Call {
  fn: string;
  auth: string | null;
  input: unknown;
}
const calls: Call[] = [];
/** Dono de cada compartilhamento no servidor. */
const shareOwner = new Map<string, string>();

function startFor(shareId: string): DeviceStatusStart {
  return {
    shareId,
    lastSequence: 0,
    serverNow: new Date().toISOString(),
    params: {
      updateIntervalSeconds: 30,
      minIntervalSeconds: 10,
      staleAfterSeconds: 120,
      maxSampleAgeSeconds: 60,
    },
  };
}

function makeApi(shares: string[] = [S1, S2, S3]) {
  let next = 0;
  return createMockApi({
    startDeviceStatus: jest.fn(async () => {
      calls.push({ fn: "start", auth, input: null });
      const shareId = shares[next++]!;
      if (auth) shareOwner.set(shareId, auth);
      return startFor(shareId);
    }),
    sendDeviceStatus: jest.fn(async () => {
      calls.push({ fn: "send", auth, input: null });
      return { result: "ACCEPTED" as const, receivedAt: null, serverNow: new Date().toISOString() };
    }),
    stopDeviceStatus: jest.fn(async (_kind: string, _id: string, shareId?: string) => {
      calls.push({ fn: "stop", auth, input: shareId });
      return { changed: true };
    }),
    stopDeviceStatusForThisDevice: jest.fn(async (input: unknown = {}) => {
      calls.push({ fn: "device", auth, input });
      return { stopped: 1 };
    }),
    revokeDeviceStatusShares: jest.fn(async (input: { shareIds: string[] }) => {
      calls.push({ fn: "shares", auth, input });
      return {
        stopped: input.shareIds.length,
        results: input.shareIds.map((shareId) => ({ shareId, outcome: "STOPPED" as const })),
      };
    }),
  } as never);
}

/** Só as revogações (sem ativação nem envio de amostra). */
function revocationCalls(): Call[] {
  return calls.filter((call) => call.fn !== "start" && call.fn !== "send");
}

/**
 * Nenhuma revogação saiu com a conta errada: o aparelho inteiro e o lote
 * levam `ownerUserId` igual à conta do token; a parada direta só para
 * compartilhamentos da própria conta.
 */
function expectNoCrossAccountRevocation() {
  for (const call of calls) {
    if (call.fn === "device" || call.fn === "shares") {
      expect(call.auth).not.toBeNull();
      expect((call.input as { ownerUserId?: string }).ownerUserId).toBe(call.auth);
    }
    if (call.fn === "stop") {
      expect(call.auth).toBe(shareOwner.get(call.input as string));
    }
  }
}

function deps(): DeviceStatusDeps {
  return {
    readBattery: async (): Promise<BatterySnapshot> => ({
      batteryLevel: 50,
      chargingState: "NOT_CHARGING",
    }),
    addTick: () => () => undefined,
    watchCharging: () => ({ remove: () => undefined }),
    addAppStateListener: () => ({ remove: () => undefined }),
    isForeground: () => false,
  };
}

/** Login (token novo) e vínculo do registro, como o ciclo de vida faz. */
function signIn(userId: string | null, sessionId: string | null): Promise<void> {
  auth = userId;
  return revocationLedger.bind(userId, sessionId);
}

beforeEach(async () => {
  resetDeviceStatusRegistry();
  disk.clear();
  held.length = 0;
  holdReads = false;
  holdWrites = false;
  failWrites = false;
  calls.length = 0;
  shareOwner.clear();
  revocationLedger.reset(storage);
  auth = A;
});
afterEach(async () => {
  await release();
  await stopAllDeviceStatus();
});

describe("Desativar enquanto o registro carrega (cenário do Codex)", () => {
  it("A desativa, B entra antes da leitura terminar: nada sai com a conta B e A guarda a intenção", async () => {
    holdReads = true;
    void signIn(A, SA);
    const api = makeApi();
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    // B entra antes de o registro de A terminar de carregar.
    void signIn(B, SB);
    await release();
    await revoking;
    await flush();

    expect(calls.filter((call) => call.auth === B)).toEqual([]);
    expectNoCrossAccountRevocation();
    // B não herdou a desativação de A…
    expect(revocationLedger.currentUserId()).toBe(B);
    expect(revocationLedger.hasDeviceRevocation()).toBe(false);
    expect(storedFor(B)).toEqual([]);
    // …e a intenção de A ficou gravada para A, com a sessão de A.
    expect(storedFor(A)).toEqual([expect.objectContaining({ type: "device", sessionId: SA })]);
  });

  it("os compartilhamentos de B continuam: B ativa depois e nada da conta B é revogado", async () => {
    holdReads = true;
    void signIn(A, SA);
    const api = makeApi([S3]);
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    void signIn(B, SB);
    const bShare = getDeviceStatusController("journey", "j-b", api, deps());
    const starting = bShare.start();
    await release();
    await revoking;
    expect(await starting).toBe(true);
    await flush();

    expect(bShare.isActive()).toBe(true);
    expect(revocationCalls()).toEqual([]);
    expectNoCrossAccountRevocation();
  });

  it("troca A → B → A: a revogação de A é reenviada só com a conta A e a sessão original", async () => {
    holdReads = true;
    void signIn(A, SA);
    const api = makeApi();
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    void signIn(B, SB);
    await release();
    await revoking;

    // A volta (reconexão posterior da conta original): o ciclo de vida reconcilia.
    await signIn(A, SA);
    await reconcileRevocations(api);
    await flush();

    expect(calls.filter((call) => call.fn === "device")).toEqual([
      {
        fn: "device",
        auth: A,
        input: expect.objectContaining({ ownerUserId: A, sourceSessionId: SA }),
      },
    ]);
    expectNoCrossAccountRevocation();
    // Confirmada pelo servidor: sai do registro de A.
    expect(revocationLedger.hasDeviceRevocation()).toBe(false);
    expect(storedFor(A)).toEqual([]);
  });

  it("logout sem novo login: nada é enviado sem conta e a intenção de A fica para o próximo login de A", async () => {
    holdReads = true;
    void signIn(A, SA);
    const api = makeApi();
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    void signIn(null, null);
    await release();
    await revoking;
    await flush();

    expect(revocationCalls()).toEqual([]);
    expect(storedFor(A)).toEqual([expect.objectContaining({ type: "device", sessionId: SA })]);

    await signIn(A, SA);
    await reconcileRevocations(api);
    expect(calls).toEqual([
      expect.objectContaining({
        fn: "device",
        auth: A,
        input: expect.objectContaining({ ownerUserId: A, sourceSessionId: SA }),
      }),
    ]);
  });

  it("nova sessão da mesma conta durante a operação: a revogação continua sendo da sessão original", async () => {
    holdReads = true;
    void signIn(A, SA);
    const api = makeApi();
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    void signIn(A, SA2);
    await release();
    await revoking;
    await flush();

    expect(calls).toEqual([
      expect.objectContaining({
        fn: "device",
        auth: A,
        input: expect.objectContaining({ ownerUserId: A, sourceSessionId: SA }),
      }),
    ]);
  });
});

describe("Troca de conta durante a gravação da revogação", () => {
  it("várias atividades: param na hora e nenhuma parada sai com a conta B", async () => {
    await signIn(A, SA);
    const api = makeApi();
    const alert = getDeviceStatusController("alert", "a-1", api, deps());
    const journey = getDeviceStatusController("journey", "j-1", api, deps());
    await alert.start();
    await journey.start();
    await flush();
    calls.length = 0;

    holdWrites = true;
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    // A coleta para antes de qualquer gravação terminar.
    expect(alert.isActive() || journey.isActive()).toBe(false);
    void signIn(B, SB);
    await release();
    await revoking;
    await flush();

    expect(calls.filter((call) => call.auth === B)).toEqual([]);
    expectNoCrossAccountRevocation();
    expect(storedFor(B)).toEqual([]);
    // A intenção inteira de A ficou com A: os dois compartilhamentos e o aparelho.
    expect(storedFor(A)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "share", shareId: S1 }),
        expect.objectContaining({ type: "share", shareId: S2 }),
        expect.objectContaining({ type: "device", sessionId: SA }),
      ]),
    );
    expect(revocationLedger.list()).toEqual([]);
  });

  it("parada de uma atividade com gravação lenta: nada sai com a conta B", async () => {
    await signIn(A, SA);
    const api = makeApi();
    const alert = getDeviceStatusController("alert", "a-1", api, deps());
    await alert.start();
    await flush();
    calls.length = 0;

    holdWrites = true;
    const stopping = alert.stop({ notifyBackend: true });
    expect(alert.isActive()).toBe(false);
    void signIn(B, SB);
    await release();
    await stopping;

    expect(calls.filter((call) => call.auth === B)).toEqual([]);
    expect(storedFor(A)).toEqual([expect.objectContaining({ type: "share", shareId: S1 })]);
    expect(storedFor(B)).toEqual([]);
  });

  it("falha de armazenamento: para na hora, só a conta A envia e nada passa para B", async () => {
    await signIn(A, SA);
    const api = makeApi();
    jest
      .mocked(api.stopDeviceStatusForThisDevice)
      .mockRejectedValueOnce(new ApiError("NETWORK", "sem rede", 0));
    const alert = getDeviceStatusController("alert", "a-1", api, deps());
    await alert.start();
    await flush();
    calls.length = 0;

    failWrites = true;
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    expect(alert.isActive()).toBe(false);
    await revoking;
    // A intenção do aparelho continua (só em memória) para A.
    expect(revocationLedger.hasDeviceRevocation()).toBe(true);
    expect(calls.every((call) => call.auth === A)).toBe(true);

    await signIn(B, SB);
    await reconcileRevocations(api);
    expect(calls.filter((call) => call.auth === B)).toEqual([]);
    expect(revocationLedger.hasDeviceRevocation()).toBe(false);
    expectNoCrossAccountRevocation();
  });
});

describe("Reenvio pendente quando a conta muda", () => {
  it("uma rodada de reenvio de A não continua com o token de B", async () => {
    // Pendências de A gravadas antes (offline): um compartilhamento e o aparelho.
    disk.set(
      ledgerSlotKeyFor(A, 0),
      JSON.stringify([
        {
          type: "share",
          shareId: S1,
          kind: "alert",
          activityId: "a-1",
          sessionId: SA,
          createdAt: new Date().toISOString(),
        },
        {
          type: "device",
          sessionId: SA,
          startedBefore: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        },
      ]),
    );
    shareOwner.set(S1, A);
    await signIn(A, SA);
    const api = makeApi();
    // O lote de A fica em voo enquanto a conta muda.
    let answer!: () => void;
    jest.mocked(api.revokeDeviceStatusShares!).mockImplementationOnce(
      (input: { shareIds: string[] }) =>
        new Promise((resolve) => {
          calls.push({ fn: "shares", auth, input });
          answer = () =>
            resolve({
              stopped: 1,
              results: input.shareIds.map((shareId) => ({ shareId, outcome: "STOPPED" as const })),
            });
        }),
    );
    const round = reconcileRevocations(api);
    await flush();
    expect(calls).toHaveLength(1);
    await signIn(B, SB);
    answer();
    await round;
    await flush();

    // A requisição que já estava em voo terminou; nenhuma nova saiu com B.
    expect(calls.filter((call) => call.auth === B)).toEqual([]);
    expectNoCrossAccountRevocation();

    // A volta: o que faltou é reenviado com a conta A.
    await signIn(A, SA);
    await reconcileRevocations(api);
    expect(calls.filter((call) => call.fn === "device")).toEqual([
      expect.objectContaining({ auth: A, input: expect.objectContaining({ ownerUserId: A }) }),
    ]);
    expectNoCrossAccountRevocation();
  });
});
