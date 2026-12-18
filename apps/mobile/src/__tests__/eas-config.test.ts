import easJson from "../../eas.json";

/**
 * Perfil `production` do EAS (Play Console — teste interno/fechado,
 * 2026-12-18): a URL da API NÃO fica escrita no `eas.json`. Ela vem da
 * variável `EXPO_PUBLIC_API_URL` do environment `production` do Expo. Um valor
 * em `build.production.env` teria precedência sobre o environment e embutiria
 * no AAB uma URL errada (era `https://api.example.invalid`).
 */
type Profile = {
  environment?: string;
  distribution?: string;
  env?: Record<string, string>;
  android?: { buildType?: string };
};

const production = (easJson as { build: Record<string, Profile> }).build.production;

describe("eas.json — perfil production", () => {
  it("usa o environment production do Expo", () => {
    expect(production?.environment).toBe("production");
  });

  it("não fixa EXPO_PUBLIC_API_URL no eas.json (nem URL de exemplo)", () => {
    expect(production?.env ?? {}).not.toHaveProperty("EXPO_PUBLIC_API_URL");
    expect(JSON.stringify(production)).not.toMatch(/example\.invalid/);
  });

  it("gera AAB para a loja", () => {
    expect(production?.distribution).toBe("store");
    expect(production?.android?.buildType).toBe("app-bundle");
  });
});
