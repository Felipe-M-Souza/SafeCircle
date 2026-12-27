import { describe, expect, it } from "vitest";
import { loadEnv, parseEscalationSteps } from "../src/config/env.js";

/** Configuração do escalonamento de SOS (ADR 0019). */
describe("SOS_ESCALATION_* (env)", () => {
  const base = { NODE_ENV: "test" } as NodeJS.ProcessEnv;

  it("desligado por padrão, com prazos 30/60/120 s", () => {
    const config = loadEnv({ ...base });
    expect(config.sosEscalation).toEqual({
      enabled: false,
      stepsSeconds: [30, 60, 120],
      pollIntervalMs: 5_000,
      reconcileIntervalMs: 60_000,
    });
  });

  it("liga e aceita prazos configurados", () => {
    const config = loadEnv({
      ...base,
      SOS_ESCALATION_ENABLED: "true",
      SOS_ESCALATION_STEPS_SECONDS: "45, 90, 180",
    });
    expect(config.sosEscalation.enabled).toBe(true);
    expect(config.sosEscalation.stepsSeconds).toEqual([45, 90, 180]);
  });

  it.each([
    "30,60",
    "30,60,120,240",
    "60,30,120",
    "30,30,120",
    "0,60,120",
    "30,60,3601",
    "a,b,c",
    "30;60;120",
  ])("rejeita prazos inválidos: %s", (raw) => {
    expect(parseEscalationSteps(raw)).toBeNull();
    expect(() => loadEnv({ ...base, SOS_ESCALATION_STEPS_SECONDS: raw })).toThrow(
      /SOS_ESCALATION_STEPS_SECONDS/,
    );
  });

  it("intervalo de varredura tem piso de 1 s (sem busy loop)", () => {
    expect(() => loadEnv({ ...base, SOS_ESCALATION_POLL_INTERVAL_MS: "100" })).toThrow(
      /SOS_ESCALATION_POLL_INTERVAL_MS/,
    );
  });

  it("intervalo da reconciliação (issue #62): configurável, entre 1 s e 1 h", () => {
    expect(
      loadEnv({ ...base, SOS_ESCALATION_RECONCILE_INTERVAL_MS: "15000" }).sosEscalation
        .reconcileIntervalMs,
    ).toBe(15_000);
    for (const raw of ["100", "3600001", "abc"]) {
      expect(() => loadEnv({ ...base, SOS_ESCALATION_RECONCILE_INTERVAL_MS: raw })).toThrow(
        /SOS_ESCALATION_RECONCILE_INTERVAL_MS/,
      );
    }
  });
});
