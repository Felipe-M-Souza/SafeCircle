import type { LiveLocationPoint, SafeJourney } from "../../lib/api";
import {
  cardinalOf,
  estimateHeading,
  estimateSpeed,
  formatDistance,
  formatDuration,
  journeyElapsedMs,
} from "../journey-metrics";

// Coordenadas SINTÉTICAS (oceano).
const T = Date.parse("2026-12-29T12:00:00.000Z");
function p(sec: number, extra: Partial<LiveLocationPoint> = {}): LiveLocationPoint {
  return {
    latitude: -30.5,
    longitude: -40.5,
    accuracy: 8,
    altitude: null,
    heading: null,
    speed: null,
    capturedAt: new Date(T + sec * 1000).toISOString(),
    receivedAt: new Date(T + sec * 1000 + 300).toISOString(),
    ...extra,
  } as LiveLocationPoint;
}

/** "Agora" = 1 s depois da captura do último ponto (salvo quando o teste diz). */
function est(
  latest: LiveLocationPoint | null,
  recent: LiveLocationPoint[],
  stale: boolean,
  now?: number,
) {
  return estimateSpeed(
    latest,
    recent,
    stale,
    now ?? (latest ? Date.parse(latest.capturedAt) + 1000 : 0),
  );
}

describe("estimateSpeed (Trajeto Seguro 2.0)", () => {
  it("Codex P2: ponto capturado há 45 s que só CHEGOU agora não vira velocidade atual", () => {
    const delayed = p(0, { speed: 10, heading: 90 });
    const now = Date.parse(delayed.capturedAt) + 45_000;
    const speed = est(delayed, [], false, now);
    expect(speed).toEqual({ kind: "unknown" });
    expect(estimateHeading(delayed, speed)).toBeNull();
    expect(est(delayed, [], false, Date.parse(delayed.capturedAt) + 20_000).kind).toBe("moving");
  });

  it("Codex P2: reenvio atrasado (captura 45 s antes, recebido agora) é detectado pelo histórico", () => {
    const history = [p(-20), p(-15), p(-10)]; // atraso normal: 0,3 s
    const delayed = p(-45, {
      speed: 10,
      heading: 90,
      receivedAt: new Date(T - 500).toISOString(),
    });
    const speed = est(delayed, history, false, T);
    expect(speed).toEqual({ kind: "unknown" });
    expect(estimateHeading(delayed, speed)).toBeNull();
  });

  it("Codex P2: aparelho de quem compartilha 60 s atrasado — leitura nova continua valendo", () => {
    // Capturas no relógio do aparelho (60 s atrás); recepção no do servidor.
    const skew = (sec: number, extra: Partial<LiveLocationPoint> = {}) =>
      p(sec - 60, { receivedAt: new Date(T + sec * 1000 + 300).toISOString(), ...extra });
    const latest = skew(0, { speed: 10 });
    const speed = est(latest, [skew(-5, { speed: 10 }), skew(-10, { speed: 10 })], false, T + 1000);
    expect(speed).toMatchObject({ kind: "moving", kmh: 36 });
  });

  it("Codex P2: ponto do próprio aparelho (relógio 60 s adiantado) + histórico da API — continua valendo", () => {
    // Histórico da API: captura no relógio do aparelho (+60 s), recepção no servidor.
    const api = (sec: number) =>
      p(sec + 60, { speed: 10, receivedAt: new Date(T + sec * 1000 + 300).toISOString() });
    // Ponto local: captura e envio no relógio do aparelho (+60 s).
    const own = p(60, { speed: 10, receivedAt: new Date(T + 60_000 + 200).toISOString() });
    const localNow = T + 60_000 + 1000;
    expect(
      estimateSpeed(own, [api(-5), api(-10)], false, localNow, { sameClock: true }),
    ).toMatchObject({ kind: "moving" });
    // Sem a marca, o histórico de outro relógio faria a leitura parecer velha.
    expect(estimateSpeed(own, [api(-5), api(-10)], false, localNow).kind).toBe("unknown");
  });

  it("sem ponto ou desatualizado: desconhecida — nunca uma medida antiga como atual", () => {
    expect(est(null, [], false)).toEqual({ kind: "unknown" });
    expect(est(p(0, { speed: 10 }), [], true)).toEqual({ kind: "unknown" });
  });

  it("velocidade do GPS: mediana das últimas leituras (sem oscilar com uma leitura ruim)", () => {
    const latest = p(10, { speed: 30 }); // pico isolado
    const recent = [p(0, { speed: 10 }), p(5, { speed: 11 })];
    const speed = est(latest, recent, false);
    expect(speed).toMatchObject({ kind: "moving", kmh: 40 }); // mediana 11 m/s
  });

  it("negativa, NaN, absurda ou imprecisa é descartada", () => {
    const latest = p(10, { speed: -1 });
    const recent = [
      p(5, { speed: Number.NaN }),
      p(0, { speed: 500 }),
      p(2, { speed: 9, accuracy: 80 }),
    ];
    // Sem leitura válida e sem deslocamento: parado só se houver base; aqui
    // as posições são iguais → deslocamento 0 → parado.
    expect(est(latest, recent, false)).toMatchObject({ kind: "stopped" });
  });

  it("parado (≈0) ≠ desconhecido", () => {
    expect(est(p(10, { speed: 0.2 }), [], false)).toMatchObject({ kind: "stopped" });
    expect(est(p(10), [], false)).toEqual({ kind: "unknown" });
  });

  it("sem velocidade do GPS: estima pelo deslocamento real entre as duas últimas leituras", () => {
    const latest = p(10, { latitude: -30.5 + 0.001 }); // ~111 m em 10 s
    const speed = est(latest, [p(0)], false);
    expect(speed.kind).toBe("moving");
    expect(speed.kind === "moving" && speed.kmh).toBeGreaterThan(35);
    expect(speed.kind === "moving" && speed.kmh).toBeLessThan(45);
  });

  it("deslocamento menor que a precisão (ruído parado): parado, não velocidade", () => {
    const latest = p(10, { latitude: -30.5 + 0.00005, accuracy: 20 }); // ~5,5 m
    expect(est(latest, [p(0, { accuracy: 20 })], false)).toMatchObject({
      kind: "stopped",
    });
  });

  it("leitura fora da janela de 30 s não entra", () => {
    const latest = p(100, { speed: 2 });
    expect(est(latest, [p(0, { speed: 30 }), p(10, { speed: 30 })], false)).toMatchObject({
      kind: "moving",
      kmh: 7,
    });
  });

  it("precisão ruim do último ponto: marcada como aproximada", () => {
    expect(est(p(10, { speed: 10, accuracy: 45 }), [], false)).toMatchObject({
      imprecise: true,
    });
  });
});

describe("estimateHeading", () => {
  it("em movimento com rumo do GPS: direção e ponto cardeal", () => {
    const latest = p(10, { speed: 10, heading: 44 });
    expect(estimateHeading(latest, est(latest, [], false))).toEqual({
      degrees: 44,
      cardinal: "NE",
    });
  });

  it("parado, devagar ou sem rumo: sem direção (nunca inventada)", () => {
    const stopped = p(10, { speed: 0.1, heading: 90 });
    expect(estimateHeading(stopped, est(stopped, [], false))).toBeNull();
    const slow = p(10, { speed: 1, heading: 90 });
    expect(estimateHeading(slow, est(slow, [], false))).toBeNull();
    const noHeading = p(10, { speed: 10 });
    expect(estimateHeading(noHeading, est(noHeading, [], false))).toBeNull();
    const stale = p(10, { speed: 10, heading: 90 });
    expect(estimateHeading(stale, est(stale, [], true))).toBeNull();
  });

  it("pontos cardeais em pt-BR (L/O)", () => {
    expect([0, 90, 180, 270, 359, 225].map(cardinalOf)).toEqual(["N", "L", "S", "O", "N", "SO"]);
  });
});

describe("formatação e tempo", () => {
  it("distância", () => {
    expect(formatDistance(0)).toBe("0 m");
    expect(formatDistance(847)).toBe("850 m");
    expect(formatDistance(3240)).toBe("3,2 km");
    expect(formatDistance(12_600)).toBe("13 km");
  });

  it("duração", () => {
    expect(formatDuration(20_000)).toBe("< 1 min");
    expect(formatDuration(12 * 60_000)).toBe("12 min");
    expect(formatDuration(65 * 60_000)).toBe("1 h 05 min");
  });

  it("tempo de trajeto pelos horários da API (em andamento x encerrado)", () => {
    const base = {
      startedAt: "2026-12-29T12:00:00.000Z",
      arrivedAt: null,
      cancelledAt: null,
    } as SafeJourney;
    expect(journeyElapsedMs(base, T + 10 * 60_000)).toBe(10 * 60_000);
    expect(
      journeyElapsedMs({ ...base, arrivedAt: "2026-12-29T12:25:00.000Z" }, T + 999 * 60_000),
    ).toBe(25 * 60_000);
    expect(
      journeyElapsedMs({ ...base, cancelledAt: "2026-12-29T12:05:00.000Z" }, T + 999 * 60_000),
    ).toBe(5 * 60_000);
  });
});
