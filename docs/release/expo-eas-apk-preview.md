# Expo/EAS — configuração e APK de preview

Como o SafeCircle está vinculado ao Expo Application Services (EAS) e como
gerar um APK Android de preview instalável. Sem publicação em loja, sem
`eas submit`, sem profile de produção. Nada aqui é segredo: `projectId`,
`owner` e slug são identificadores públicos.

## Conta e projeto

| Item          | Valor                                                                   |
| ------------- | ----------------------------------------------------------------------- |
| Conta Expo    | `felipemsouza` (desde 2026-12-15; ver "Migração de conta EAS")          |
| Projeto EAS   | `@felipemsouza/safecircle` — criado em 2026-12-15, não existia          |
| Slug          | `safecircle`                                                            |
| `projectId`   | `4e5dd797-7485-46fc-b1a1-dfdeabec6803`                                  |
| Dashboard     | https://expo.dev/accounts/felipemsouza/projects/safecircle              |
| Identidade    | `com.safecircle.app` (Android e iOS), scheme `safecircle`               |
| Expo SDK      | 57 (`expo ~57.0.23`, React Native 0.86)                                 |
| EAS CLI usado | `eas-cli/24.6.0`, via `pnpm dlx eas-cli@latest` (sem instalação global) |

O app Expo vive em `apps/mobile/`; todos os comandos EAS rodam a partir dele.
Os arquivos `app.json` e `eas.json` ficam nesse diretório.

## Migração de conta EAS (2026-12-15)

O projeto original, `@felipe_melo_souza/safecircle` (`projectId`
`d61985af-730f-4bb3-91ba-92c22abd57e4`), ficou inacessível: não há mais acesso
à conta `felipe_melo_souza`. Ele fica só como referência histórica. Nada foi
transferido, apagado ou alterado nele.

- Novo vínculo: `@felipemsouza/safecircle`, `projectId`
  `4e5dd797-7485-46fc-b1a1-dfdeabec6803`. Só `owner` e `extra.eas.projectId`
  mudaram no `app.json`.
- `android.package` (`com.safecircle.app`), nome, ícone, splash, versão e
  profiles do `eas.json` **não mudaram**.
- **Assinatura nova.** A keystore Android do projeto antigo é inacessível. O
  novo projeto tem uma keystore nova, gerada e guardada pelo EAS na primeira
  build. Ela passa a ser a credencial oficial das builds Android.
- **Builds antigas não atualizam para as novas.** Um APK assinado pela chave
  antiga precisa ser desinstalado uma vez antes de instalar o primeiro APK do
  projeto novo. Isso apaga os dados locais do app; é preciso entrar de novo.
  Daí em diante, builds com a chave nova atualizam normalmente.
- Variáveis do ambiente `preview` não foram herdadas e foram recriadas no
  projeto novo: só `EXPO_PUBLIC_API_URL` (ver abaixo).
- **Push no Android:** a entrega pela Expo usa a chave FCM V1 (conta de
  serviço do Firebase `safecircle-9dedd`, o mesmo de `google-services.json`)
  cadastrada nas credenciais do projeto EAS. O projeto novo não herda essa
  chave. Enquanto ela não for enviada em expo.dev → projeto → Credentials →
  Android → FCM V1, push para aparelhos Android não é entregue.

## Autenticação

O EAS CLI guarda a sessão localmente. Verifique antes de qualquer comando:

```bash
cd apps/mobile
pnpm dlx eas-cli@latest whoami
```

Se não estiver autenticado, `pnpm dlx eas-cli@latest login` abre o login no
navegador. Nunca cole senha, token ou cookie em chat, script ou repositório.
Um `EXPO_TOKEN` só faz sentido em CI, como secret do provedor, e não é usado
neste fluxo.

## Profiles de build (`apps/mobile/eas.json`)

| Profile       | Distribuição | Android          | `EXPO_PUBLIC_APP_ENV` | `EXPO_PUBLIC_API_URL`                                 |
| ------------- | ------------ | ---------------- | --------------------- | ----------------------------------------------------- |
| `development` | internal     | APK (dev client) | development           | `http://10.0.2.2:3000` (emulador → host)              |
| `preview`     | internal     | APK              | preview               | `https://staging-api.example.invalid` (placeholder)   |
| `preview-apk` | internal     | APK              | preview               | **variável de ambiente EAS** do ambiente `preview`    |
| `production`  | store        | AAB              | production            | **variável de ambiente EAS** do ambiente `production` |

`preview-apk` é o profile desta entrega. Ele não carrega URL de API no
repositório: lê `EXPO_PUBLIC_API_URL` das variáveis de ambiente EAS do ambiente
`preview` (`environment: "preview"`), para que um endpoint temporário de teste
não vire endpoint permanente commitado.

`production` (2026-12-18) segue o mesmo padrão: `environment: "production"` e
nenhuma URL no `eas.json` (um valor em `env` teria precedência sobre o
environment e era `https://api.example.invalid`). A URL vem de
`EXPO_PUBLIC_API_URL` do environment `production` do Expo, pública por natureza
(vai embutida no app). Gera AAB **só para teste interno/fechado da Play
Console**, sem `eas submit`. O teste `src/__tests__/eas-config.test.ts` impede a
volta de uma URL fixa no perfil. Antes de buildar, conferir a URL efetiva:

```bash
eas env:exec production 'node -e "console.log(process.env.EXPO_PUBLIC_API_URL)"'
```

## Ambiente da API usado pelo APK

`EXPO_PUBLIC_*` vai para o bundle e é público. O app lê `EXPO_PUBLIC_API_URL`
em `apps/mobile/src/config.ts` e, se a variável não existir, usa
`http://localhost:3000`.

Estado em 2026-09-16: a API de preview roda no Railway em
https://api-production-9e007.up.railway.app (ver
`railway-api-preview.md`) e a variável `EXPO_PUBLIC_API_URL` do ambiente
`preview` do EAS aponta para ela (`eas env:list --environment preview`).
A **primeira build** (`4fea644d`) foi gerada antes disso e aponta para
`http://localhost:3000`: instala e abre, mas não tem fluxo ponta a ponta. A
**segunda build** (abaixo) carrega a URL real.

Para trocar a URL, sem commitar:

```bash
cd apps/mobile
pnpm dlx eas-cli@latest env:create --environment preview --name EXPO_PUBLIC_API_URL --value https://SUA-API-DE-PREVIEW --visibility plaintext
```

- URL `https` pública (túnel ou staging): funciona com a configuração atual.
- URL `http` na rede local (ex.: `http://192.168.x.x:3000`): a build de release
  bloqueia cleartext (`expo-build-properties` → `usesCleartextTraffic: false`).
  Seria preciso permitir cleartext só nesse profile, o que exige decisão
  explícita; não foi feito.

Nunca colocar em `EXPO_PUBLIC_*`: `JWT_SECRET`, `DATABASE_URL`,
`METRICS_TOKEN`, `EXPO_ACCESS_TOKEN`, service accounts, chaves privadas ou
senhas.

## Validação executada

| Verificação                                                | Resultado                                                                                                                                                                     |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx expo-doctor`                                          | 21/21 após as correções abaixo                                                                                                                                                |
| `eas config --platform android --profile preview-apk`      | owner, projectId, package, versão 0.1.0, `buildType: apk`, `distribution: internal` corretos                                                                                  |
| Validação do repositório (`pnpm release:check --skip-e2e`) | lint, format, typecheck, build, audit, db:check, migrations, blockers PASS; suíte da API 39 arquivos/503 testes e mobile 35/195 verdes após corrigir o isolamento de um teste |

Correções feitas pelo Expo Doctor:

- `android.usesCleartextTraffic` não é um campo válido do `app.json` (não tinha
  efeito). A intenção passou para o plugin `expo-build-properties`
  (`android.usesCleartextTraffic: false`), que gera a configuração nativa.
- `expo`, `expo-location` e `expo-notifications` alinhados às versões patch do
  SDK 57 (`expo install --fix`). Sem upgrade de SDK.

## Credenciais Android

A keystore Android do projeto `@felipemsouza/safecircle` foi gerada pelo EAS
(EAS-managed) na primeira build, em 2026-12-15, e é a credencial oficial das
builds Android daqui em diante:

- nunca regenerar, substituir ou apagar no EAS; não usar
  `--clear-credentials`;
- nunca versionar `credentials.json` nem `*.jks` (o `.gitignore` não é motivo
  para relaxar: confira `git status` antes de qualquer commit);
- nenhuma senha é registrada aqui.

**Backup local obrigatório**, feito na máquina do responsável (nunca no
repositório, em chat ou em nuvem sem decisão explícita):

```bash
cd apps/mobile
pnpm dlx eas-cli@latest credentials --platform android
# escolher o profile preview-apk → Keystore → Download credentials
```

Mover o `credentials.json` e o `.jks` baixados para fora do repositório,
por exemplo `Documents\SafeCircle-Credentials\android\`, e manter uma
segunda cópia criptografada e offline.

## Gerar o APK

```bash
cd apps/mobile
pnpm dlx eas-cli@latest build --platform android --profile preview-apk
```

Acompanhe até o status final (`FINISHED`, `FAILED` ou `CANCELED`); entrar na
fila (`QUEUED`) não é sucesso. As builds ficam em
https://expo.dev/accounts/felipemsouza/projects/safecircle/builds.

## Builds históricas (projeto antigo `@felipe_melo_souza`, assinatura antiga)

Status: **APK BUILT — DEVICE INSTALLATION PENDING**.

| Item                | Valor                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| EAS build ID        | `4fea644d-42d2-4b5c-98ca-45999dcbeb94`                                                                      |
| Status              | `FINISHED` (criada 2026-09-16 05:22 UTC, concluída 05:29 UTC)                                               |
| Página da build     | https://expo.dev/accounts/felipe_melo_souza/projects/safecircle/builds/4fea644d-42d2-4b5c-98ca-45999dcbeb94 |
| APK (download)      | https://expo.dev/artifacts/eas/6oIM6YFi7UZh91idE1eq3_jWAN1TIvRA95XQH1WY0zs.apk (link transitório do Expo)   |
| Profile             | `preview-apk` (internal, APK)                                                                               |
| Versão              | `0.1.0`, `versionCode` 1 (inicializado remotamente pelo EAS; `appVersionSource: remote`)                    |
| Git SHA             | `8846500ca8a33936b8dd28c7a587dd9d97c3771f` (branch `chore/expo-eas-apk-preview`)                            |
| Ambiente            | `EXPO_PUBLIC_APP_ENV=preview`; **sem `EXPO_PUBLIC_API_URL`** → fallback `http://localhost:3000`             |
| Credenciais Android | keystore gerada e gerenciada pelo EAS nesta build (primeira do projeto); nada exportado ou versionado       |

O link do artefato é fornecido pelo Expo e pode expirar; a página da build é a
referência estável. Como não havia API de preview, este APK instala e abre mas
não completa login nem fluxos que chamem a API (limitação descrita acima).

### Segunda build — com a URL da API (recomendada para instalar)

Status: **APK BUILT — DEVICE INSTALLATION PENDING**.

| Item            | Valor                                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------- |
| EAS build ID    | `8dd7ce01-e4b6-4d2b-b712-2c302ae90894`                                                                      |
| Status          | `FINISHED` (criada 2026-09-16 16:20 UTC, concluída 17:09 UTC)                                               |
| Página da build | https://expo.dev/accounts/felipe_melo_souza/projects/safecircle/builds/8dd7ce01-e4b6-4d2b-b712-2c302ae90894 |
| APK (download)  | https://expo.dev/artifacts/eas/cPKcGDkaTgSckDS_u0NstwD4lLJVzTH8BgBja3G0eZI.apk (link transitório do Expo)   |
| Profile         | `preview-apk` (internal, APK)                                                                               |
| Versão          | `0.1.0`, `versionCode` 1                                                                                    |
| Git SHA         | `3c636e9`                                                                                                   |
| Ambiente        | `EXPO_PUBLIC_APP_ENV=preview`; `EXPO_PUBLIC_API_URL` carregada do ambiente `preview` do EAS (Railway)       |
| Credenciais     | mesma keystore gerenciada pelo EAS da primeira build                                                        |

Este é o APK a instalar: cadastro, login, grupos e alertas falam com a API do
Railway. Validação em aparelho continua `NOT EXECUTED` até alguém instalar e
executar o plano manual.

## Instalação manual no aparelho

1. Abra a página da build no Expo (link acima) no próprio aparelho Android ou
   escaneie o QR code da página.
2. Baixe o APK e permita a instalação de fontes desconhecidas quando o Android
   pedir (apenas para esta instalação).
3. Abra o SafeCircle. O rodapé da tela inicial mostra versão e ambiente
   (`preview`).

## Limitações e o que não foi feito

- Nenhuma validação em aparelho físico foi executada nesta tarefa:
  `NOT EXECUTED — requires physical Android device`.
- A primeira build (`4fea644d`) não tem fluxo ponta a ponta (sem URL de API);
  a segunda tem. A API do Railway é preview: sem SLA nem backup agendado.
- `EXPO_PUBLIC_GIT_SHA` não é injetado pelo EAS neste profile; o rodapé mostra
  o commit apenas quando a variável é definida na build.
- iOS não configurado (sem credenciais Apple); nenhuma build iOS.
- EAS Update não foi ativado (os profiles têm `channel`, mas o app não inclui
  `expo-updates`); EAS Hosting não configurado.
- Sem `ACCESS_BACKGROUND_LOCATION`: a localização ao vivo começa só com o app
  aberto e continua com a tela bloqueada por serviço em primeiro plano, com
  notificação fixa (ADR 0015, que substituiu o foreground-only do ADR 0013).
- Nenhum `eas submit`, nenhuma publicação em Google Play ou App Store.
