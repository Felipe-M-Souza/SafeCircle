import { createApiClient } from "../api";
import {
  MIN_SIGNIFICANT_SKEW_MS,
  noteServerDate,
  resetServerClock,
  serverClockOffsetMs,
  serverNow,
} from "../server-clock";

/**
 * Relógio do servidor (RC bugfix JOURNEY-OVERDUE): o contador do trajeto usa
 * o `Date` das respostas da API, para que um celular com relógio errado não
 * zere cedo/tarde demais. Nada aqui decide transição — só exibição.
 */
const LOCAL = Date.parse("2026-09-12T21:00:00.000Z");

afterEach(() => {
  resetServerClock();
});

describe("server-clock", () => {
  it("sem amostra, o relógio do servidor é o local", () => {
    expect(serverClockOffsetMs()).toBe(0);
    expect(serverNow(LOCAL)).toBe(LOCAL);
  });

  it("aparelho atrasado 5 min: offset positivo", () => {
    noteServerDate(new Date(LOCAL + 5 * 60_000).toUTCString(), LOCAL);
    expect(serverClockOffsetMs()).toBe(5 * 60_000);
    expect(serverNow(LOCAL)).toBe(LOCAL + 5 * 60_000);
  });

  it("aparelho adiantado 3 min: offset negativo", () => {
    noteServerDate(new Date(LOCAL - 3 * 60_000).toUTCString(), LOCAL);
    expect(serverClockOffsetMs()).toBe(-3 * 60_000);
  });

  it("diferença abaixo do ruído (resolução de 1 s do cabeçalho) é ignorada", () => {
    noteServerDate(new Date(LOCAL + MIN_SIGNIFICANT_SKEW_MS - 1000).toUTCString(), LOCAL);
    expect(serverClockOffsetMs()).toBe(0);
  });

  it("cabeçalho ausente, inválido ou implausível não altera o offset", () => {
    noteServerDate(new Date(LOCAL + 60_000).toUTCString(), LOCAL);
    noteServerDate(null, LOCAL);
    noteServerDate(undefined, LOCAL);
    noteServerDate("não é data", LOCAL);
    noteServerDate(new Date(LOCAL + 30 * 24 * 60 * 60_000).toUTCString(), LOCAL);
    expect(serverClockOffsetMs()).toBe(60_000);
  });

  it("o cliente HTTP registra o cabeçalho Date de cada resposta", async () => {
    const originalFetch = globalThis.fetch;
    const serverDate = new Date(Date.now() + 10 * 60_000).toUTCString();
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "[]",
      headers: { get: (name: string) => (name.toLowerCase() === "date" ? serverDate : null) },
    })) as unknown as typeof fetch;
    try {
      const api = createApiClient({
        getAccessToken: () => "token-de-teste",
        refreshAccessToken: async () => null,
      });
      await api.listMyJourneys("ACTIVE");
      // ~10 min, com tolerância para a resolução de segundos do cabeçalho.
      expect(Math.abs(serverClockOffsetMs() - 10 * 60_000)).toBeLessThan(2_000);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
