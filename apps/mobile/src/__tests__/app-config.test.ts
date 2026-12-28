import appJson from "../../app.json";
import googleServices from "../../google-services.json";

/**
 * Coerência do `app.json` (achado em aparelho, 2026-09-16): o app decide se
 * pode montar o mapa nativo pelo sinalizador público
 * `extra.googleMapsApiKeyConfigured`, porque o Expo remove `android.config` da
 * configuração pública. Este teste impede que os dois saiam de sincronia: chave
 * presente ⇔ sinalizador `true`. Sem isso, ou o app fecha (mapa sem chave) ou
 * esconde um mapa que funcionaria.
 */
type AppJson = {
  expo: {
    android?: {
      package?: string;
      googleServicesFile?: string;
      config?: { googleMaps?: { apiKey?: string } };
    };
    extra?: { googleMapsApiKeyConfigured?: unknown };
  };
};

const expo = (appJson as AppJson).expo;

describe("app.json — Google Maps", () => {
  it("extra.googleMapsApiKeyConfigured espelha a presença de android.config.googleMaps.apiKey", () => {
    const key = expo.android?.config?.googleMaps?.apiKey ?? "";
    const configured = key.trim().length > 0;
    expect(expo.extra?.googleMapsApiKeyConfigured).toBe(configured);
  });

  it("a chave, quando existe, tem o formato de uma chave de API do Google (pública, restrita ao pacote)", () => {
    const key = expo.android?.config?.googleMaps?.apiKey ?? "";
    if (key.length === 0) return;
    expect(key).toMatch(/^AIza[0-9A-Za-z_-]{35}$/);
  });
});

/**
 * Coerência do Firebase (achado em aparelho, 2026-09-18): sem
 * `google-services.json` o push no Android falha na obtenção do token, e o
 * sintoma é silêncio — nenhum aparelho se cadastra e nada é enviado.
 *
 * Dois desencontros produzem exatamente esse mesmo silêncio: o arquivo
 * declarado mas ausente, e o arquivo presente mas de outro projeto ou de outro
 * pacote. Um arquivo do projeto errado é o pior dos dois, porque parece certo.
 */
describe("app.json — Firebase", () => {
  it("declara o google-services.json, necessário para o push no Android", () => {
    expect(expo.android?.googleServicesFile).toBe("./google-services.json");
  });

  it("o pacote dentro do google-services.json bate com o do app.json", () => {
    // Importado, e nao lido do disco: sem o arquivo o proprio build falha, e
    // o tsconfig do app nao expoe tipos do Node de proposito.
    const services = googleServices as unknown as {
      project_info: { project_id: string };
      client: { client_info: { android_client_info: { package_name: string } } }[];
    };

    const pacotes = services.client.map((c) => c.client_info.android_client_info.package_name);
    expect(pacotes).toContain(expo.android?.package);
    expect(services.project_info.project_id.length).toBeGreaterThan(0);
  });
});

/**
 * Chaves Google de cliente (issue #76, `docs/security/google-client-keys.md`).
 *
 * As duas chaves versionadas são identificadores de cliente: vão dentro de cada
 * APK e a proteção delas é a restrição no Google Cloud (pacote + SHA-1 + APIs),
 * não o sigilo. Estes testes guardam o que depende do repositório: a chave do
 * Maps não vaza para a configuração pública (que vai no bundle JS), o
 * `google-services.json` não carrega credencial privada, e Maps e Firebase
 * seguem com chaves separadas, para que cada uma tenha só as APIs que usa.
 */
const GOOGLE_API_KEY = /AIza[0-9A-Za-z_-]{35}/g;

describe("Chaves Google de cliente — segregação e exposição", () => {
  it("a chave do Maps só existe em android.config (o Expo a tira da configuração pública)", () => {
    const { android, ...rest } = expo;
    const { config, ...androidRest } = android ?? {};
    void config;
    expect(JSON.stringify({ ...rest, android: androidRest }).match(GOOGLE_API_KEY)).toBeNull();
  });

  it("o google-services.json não contém credencial privada nem cliente de outro app", () => {
    const text = JSON.stringify(googleServices);
    for (const proibido of [
      "private_key",
      "client_email",
      "service_account",
      "client_secret",
      "BEGIN PRIVATE KEY",
    ]) {
      expect(text).not.toContain(proibido);
    }
    const services = googleServices as unknown as {
      client: { client_info: { android_client_info: { package_name: string } } }[];
    };
    const pacotes = services.client.map((c) => c.client_info.android_client_info.package_name);
    expect(new Set(pacotes)).toEqual(new Set([expo.android?.package]));
  });

  it("Maps e Firebase usam chaves distintas (restrições de API independentes)", () => {
    const maps = expo.android?.config?.googleMaps?.apiKey ?? "";
    const firebase = JSON.stringify(googleServices).match(GOOGLE_API_KEY) ?? [];
    if (maps.length === 0) return;
    expect(firebase.length).toBeGreaterThan(0);
    expect(firebase).not.toContain(maps);
  });
});

/**
 * Foto de perfil (ADR 0022): a câmera é a ÚNICA permissão nova, pedida só no
 * toque em "Tirar foto". A galeria usa o seletor do sistema (sem permissão de
 * armazenamento) e o microfone nunca é usado.
 */
describe("app.json — permissões da foto de perfil", () => {
  type Perms = {
    expo: {
      android: { permissions: string[]; blockedPermissions: string[] };
      plugins: Array<string | [string, Record<string, unknown>]>;
    };
  };
  const config = (appJson as unknown as Perms).expo;

  it("não bloqueia mais a câmera (declarada pela biblioteca, pedida só sob demanda)", () => {
    expect(config.android.blockedPermissions).not.toContain("android.permission.CAMERA");
  });

  it("mantém bloqueados armazenamento amplo, microfone e localização em segundo plano", () => {
    for (const permission of [
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      "android.permission.RECORD_AUDIO",
      "android.permission.ACCESS_BACKGROUND_LOCATION",
    ]) {
      expect(config.android.blockedPermissions).toContain(permission);
    }
    expect(config.android.permissions).not.toContain("android.permission.READ_MEDIA_IMAGES");
    expect(config.android.permissions).not.toContain("android.permission.CAMERA");
  });

  // Vem do modelo de projeto da Expo, não de um recurso do app: deixaria o
  // SafeCircle desenhar por cima de outros aplicativos.
  it("bloqueia desenhar sobre outros apps e não a pede em lugar nenhum", () => {
    expect(config.android.blockedPermissions).toContain("android.permission.SYSTEM_ALERT_WINDOW");
    expect(config.android.permissions).not.toContain("android.permission.SYSTEM_ALERT_WINDOW");
  });

  it("não bloqueia nenhuma permissão que o próprio app declara", () => {
    for (const permission of config.android.permissions) {
      expect(config.android.blockedPermissions).not.toContain(permission);
    }
  });

  it("configura o expo-image-picker sem microfone e com textos em pt-BR", () => {
    const entry = config.plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === "expo-image-picker",
    ) as [string, Record<string, unknown>] | undefined;
    expect(entry).toBeDefined();
    expect(entry![1].microphonePermission).toBe(false);
    expect(String(entry![1].cameraPermission)).toMatch(/foto de perfil/);
  });
});
