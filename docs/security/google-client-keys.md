# Chaves Google de cliente — inventário, riscos e verificação

Estabilização 04.2 (issue #76, item 34 do checklist de segurança de release).
Revisão local feita em 2026-12-27, sobre a main `318eb37`. **Este documento
não contém valores de chave.** Cada chave é identificada pelos 4 últimos
caracteres, como o GitHub os mostra, e pelos 12 primeiros hex do SHA-256 do
valor. Esses dados servem para conferir qual chave é qual no Google Cloud sem
copiar o valor.

## Resumo

- O app tem **duas chaves de API Google**, ambas de **cliente Android**:
  Maps e Firebase.
- Ambas vão dentro de cada APK/AAB. Qualquer pessoa que instale o app pode
  extraí-las. Ambas também estão no histórico de um repositório **público**
  desde setembro de 2026. A proteção delas é **a restrição no Google Cloud**
  (pacote + certificado + APIs permitidas), não o sigilo. Rotacionar sem
  restringir não resolve nada.
- Nenhuma credencial secreta do Google (conta de serviço, chave privada, OAuth
  client secret) existe no repositório ou no histórico.
- **Risco principal: a restrição por certificado pode estar desatualizada.** A
  restrição da chave do Maps foi documentada com o SHA-1 da keystore do projeto
  EAS **antigo** (2026-09-16). Em 2026-12-15 a keystore mudou (migração da conta
  EAS). Se a restrição não foi atualizada, as builds novas recebem negação do
  Maps (mapa em branco). O mesmo vale para a chave do Firebase, se tiver
  restrição por app: nesse caso o push falha em silêncio. **NOT VERIFIED**: sem
  acesso ao Google Cloud nesta revisão.

## Inventário

| ID  | Chave                               | Finalidade                                                                                           | Onde está                                                               | Como chega ao app                                                            | Introduzida                                       | Ambiente                                                           |
| --- | ----------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| K1  | `AIza…BLLQ` · sha256 `6c9b77e4c246` | Maps SDK for Android (`react-native-maps`, mapa da localização ao vivo e do seletor de lugar seguro) | `apps/mobile/app.json` → `expo.android.config.googleMaps.apiKey`        | `<meta-data com.google.android.geo.API_KEY>` no `AndroidManifest.xml` gerado | `8314962`, 2026-09-16, inserida pelo proprietário | todos os profiles EAS (uma chave só)                               |
| K2  | `AIza…SVv4` · sha256 `8b581f806137` | Firebase (Installations + Cloud Messaging) para obter o token de push no Android                     | `apps/mobile/google-services.json` → `client[0].api_key[0].current_key` | plugin `google-services` do Gradle → recurso `google_api_key`                | `d817029`, 2026-09-18                             | todos os profiles EAS (um projeto Firebase só, `safecircle-9dedd`) |

### Identificadores públicos (não são credenciais)

`project_id` e `project_number` do Firebase, `mobilesdk_app_id`,
`storage_bucket`, `projectId` do EAS e o pacote `com.safecircle.app`. Todos
viajam no APK e identificam o app; nenhum autoriza nada sozinho.

### Credenciais efetivamente secretas (fora do repositório)

| Credencial                                                                                 | Onde fica                                      | Verificação no repositório                                                                   |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Chave privada da conta de serviço do Firebase (FCM V1), usada pela Expo para entregar push | Credenciais do projeto EAS                     | 0 ocorrências de `private_key`, `service_account`, `client_email` ou PEM em todo o histórico |
| Keystore Android (upload key)                                                              | EAS (gerenciada) + backup local do responsável | `*.jks`, `*.keystore`, `credentials.json` no `.gitignore`; nada versionado                   |
| App signing key do Google Play (se Play App Signing)                                       | Google Play                                    | n/a                                                                                          |
| `EXPO_TOKEN` e segredos da API                                                             | EAS / Railway                                  | `.env*` ignorado; só `.env.example` versionado                                               |
| OAuth client secret                                                                        | não existe (o app não usa login com Google)    | 0 ocorrências de `GOCSPX-` / `client_secret`                                                 |

## Evidências de exposição (2026-12-27)

| Verificação                                           | Resultado                                                                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Arquivos versionados com padrão `AIza…`               | 2: `app.json` (K1) e `google-services.json` (K2)                                                                                      |
| Histórico completo (`git log --all -p`)               | só K1 e K2, só nesses 2 arquivos, só nos commits `8314962` e `d817029`; nenhuma chave antiga ou rotacionada                           |
| GitHub Secret Scanning                                | **2 alertas abertos**, `google_api_key`, `publicly_leaked: true`, `validity: unknown`: #1 = K1, #2 = K2. Nenhum outro tipo de segredo |
| Repositório                                           | **público**                                                                                                                           |
| Bundle JS (`expo export --platform android`)          | 0 ocorrências de chave                                                                                                                |
| Configuração pública do Expo (`Constants.expoConfig`) | 0. K1 aparece só em `android.config` e no manifest, que o Expo não expõe ao JS                                                        |
| Logs do app                                           | nenhum `console.*` imprime `expoConfig`, chave ou configuração do Maps                                                                |
| `eas.json` (env dos profiles)                         | nenhuma chave Google; só `EXPO_PUBLIC_APP_ENV` e `EXPO_PUBLIC_API_URL`                                                                |
| API (`apps/api`)                                      | não usa Google, Firebase nem FCM diretamente (push sai pela Expo)                                                                     |
| Workflows do GitHub Actions                           | nenhum segredo Google referenciado                                                                                                    |
| Arquivos locais não versionados                       | nenhum outro arquivo com chave Google fora de `node_modules`                                                                          |
| Builds e logs de build EAS                            | **NOT VERIFIED** (sem acesso ao EAS nesta revisão). O APK sempre contém K1 e K2 por desenho                                           |

Guardas automáticas, em `apps/mobile/src/__tests__/app-config.test.ts`:

- K1 só existe em `android.config`, nunca em `extra` ou outro campo público;
- `google-services.json` sem credencial privada e só com o pacote do app;
- K1 ≠ K2, para que cada uma tenha só as APIs que usa;
- `extra.googleMapsApiKeyConfigured` coerente com K1;
- pacote do `google-services.json` igual ao do `app.json`.

## Matriz de riscos

| #   | Credencial | Risco                                                                                                                                                                                 | Probabilidade                            | Impacto                                            | Estado                                                                   | Mitigação                                                                                                                                                                                                                                                    |
| --- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | K1         | Restrição com o SHA-1 da keystore **antiga** (antes de 2026-12-15) → Maps nega as builds novas → mapa em branco (o app mostra o cartão de falha e "Abrir no app de mapas", sem crash) | média                                    | alto para a localização ao vivo                    | **NOT VERIFIED**                                                         | Conferir e **adicionar** os SHA-1 atuais antes de remover o antigo (ver checklist)                                                                                                                                                                           |
| R2  | K2         | Se tiver restrição por app com o SHA-1 antigo → falha no Firebase Installations → token de push não é obtido → nenhum push no Android                                                 | média                                    | **crítico** (SOS não notifica)                     | **NOT VERIFIED**                                                         | Idem; validar com o roteiro de registro de push no aparelho                                                                                                                                                                                                  |
| R3  | K1 e K2    | Distribuição pela Play Store com Play App Signing: o Google reassina com outra chave → um terceiro SHA-1 precisa estar na restrição                                                   | alta, na 1ª publicação                   | crítico (mapa e push quebram só na versão da loja) | **NOT VERIFIED**                                                         | Adicionar o SHA-1 da app signing key da Play Console antes da 1ª publicação                                                                                                                                                                                  |
| R4  | K1         | Sem restrição de API (ou com API paga liberada) → a chave extraída do APK/GitHub é usada em Geocoding, Places, Directions, Static Maps → **cobrança** no projeto                      | baixa a média (chave pública e indexada) | alto (financeiro)                                  | **NOT VERIFIED**. O registro de 2026-09-16 diz "só Maps SDK for Android" | Restrição de API = só Maps SDK for Android; alerta de orçamento; cota diária                                                                                                                                                                                 |
| R5  | K2         | Chave criada automaticamente pelo Firebase costuma vir **sem restrição de app** e com várias APIs liberadas → abuso de cota em APIs Firebase/Google                                   | média                                    | médio (cota, eventualmente custo)                  | **NOT VERIFIED**                                                         | Restringir a Android (pacote + SHA-1) e às APIs que o token de push usa: Firebase Installations API **e FCM Registration API** (`fcmregistrations.googleapis.com`, que é diferente da Firebase Cloud Messaging API). Sem a de registro, o token não é obtido |
| R6  | K1 e K2    | Uma chave por todos os ambientes (dev, preview, produção) → abuso ou erro de restrição afeta todos; métricas misturadas                                                               | —                                        | baixo                                              | confirmado (desenho atual)                                               | Aceitável na fase atual; chaves por ambiente são opcionais no futuro                                                                                                                                                                                         |
| R7  | K1 e K2    | Alertas de Secret Scanning abertos sem triagem → ruído que esconde um segredo real futuro                                                                                             | —                                        | baixo                                              | confirmado                                                               | Após verificar R1–R5, encerrar os 2 alertas como "won't fix" com justificativa (chave de cliente restrita). Ação no GitHub, exige autorização                                                                                                                |
| R8  | docs       | README e ADR 0007 diziam "nunca versione a chave"/"não versionada", contradizendo o `app.json`                                                                                        | —                                        | baixo (confusão em rotação/incidente)              | **corrigido** neste PR                                                   | —                                                                                                                                                                                                                                                            |

Uso indevido e cobrança: o Maps SDK for Android (carregamento de mapa
dinâmico em mobile) não é cobrado. O risco financeiro está nas **outras**
APIs que uma chave sem restrição de API consegue chamar. Restringir o pacote
não protege chamadas REST: o cabeçalho de pacote e SHA-1 pode ser forjado por
quem extrai a chave. Por isso a restrição de **API** é a que de fato limita o
custo, e o alerta de orçamento é a rede de segurança.

## Impacto de restringir ou rotacionar

- **Restringir (recomendado), sem rotacionar:** não exige build nova.
  - **Adicionar** SHA-1s nunca quebra nada.
  - **Remover** um SHA-1 ou uma API corta na hora todas as instalações que
    dependiam dele.
  - Ordem segura: adicionar os SHA-1 atuais (EAS e Play App Signing), validar
    no aparelho, e só então remover o antigo.
  - Mudanças de restrição levam até alguns minutos para propagar.
- **Rotacionar K1:** a chave fica no manifest. Exige editar o `app.json` e
  fazer **build nova**.
  - As instalações antigas perdem o mapa assim que a chave antiga for
    excluída: o app mostra o cartão de falha e "Abrir no app de mapas", sem
    crash.
  - Manter as duas ativas até a base migrar.
- **Rotacionar K2:** exige um `google-services.json` novo (Firebase Console →
  configurações do app) e **build nova**.
  - As instalações antigas deixam de renovar a instalação do Firebase e o
    token. O push para elas pode parar sem aviso.
  - Só com uma justificativa forte, como abuso comprovado, e com as duas
    chaves ativas durante a transição.
- **O histórico público não se limpa com rotação**, e isso não é necessário: a
  chave também está em cada APK distribuído. O que neutraliza a exposição é a
  restrição.
- **A keystore não muda**: trocar a keystore exigiria atualizar de novo todos
  os SHA-1 (ver `docs/release/expo-eas-apk-preview.md`).

## Verificações externas pendentes (NOT VERIFIED)

Feitas pelo proprietário, **só leitura** primeiro. Qualquer mudança é uma
etapa separada, com autorização.

1. **Certificados atuais** (só leitura):
   - expo.dev → projeto `@felipemsouza/safecircle` → Credentials → Android →
     `com.safecircle.app`: anotar SHA-1 e SHA-256 da keystore;
   - Play Console → Integridade do app → Assinatura de apps: anotar o SHA-1 e
     o SHA-256 da **chave de assinatura do app** e da **chave de upload**.
2. **K1** (Google Cloud → projeto da chave → APIs e serviços → Credenciais →
   chave terminada em `BLLQ`):
   - restrição de app = **Apps Android**, com `com.safecircle.app` + os SHA-1
     do passo 1;
   - verificar se ainda há só o SHA-1 antigo;
   - restrição de API = **só Maps SDK for Android**;
   - Métricas: tráfego e erros dos últimos 30 dias. Picos ou chamadas de
     outras APIs indicam abuso; `403`/`REQUEST_DENIED` desde 2026-12-15
     confirmam R1.
3. **K2** (Google Cloud do projeto `safecircle-9dedd` → Credenciais → chave
   terminada em `SVv4`, geralmente "Android key (auto created by Firebase)"):
   - restrição de app;
   - lista de APIs: no mínimo **Firebase Installations API**
     (`firebaseinstallations.googleapis.com`) e **FCM Registration API**
     (`fcmregistrations.googleapis.com`), que é por onde o SDK do Firebase
     Messaging obtém o token. **Não confundir** com a Firebase Cloud Messaging
     API (`fcm.googleapis.com`), usada pelo envio no servidor da Expo com a
     conta de serviço, não por esta chave. Sem a FCM Registration API, o
     `getExpoPushTokenAsync` falha e nenhum push chega
     (ref.: docs.expo.dev/push-notifications/fcm-credentials);
   - antes de restringir as APIs, conferir em Métricas quais APIs a chave
     realmente chama, e só então fechar a lista.
4. **Firebase Console** → Configurações do projeto → app Android
   `com.safecircle.app`: impressões digitais SHA cadastradas. Não são exigidas
   pelo FCM, mas convém refletirem a keystore atual.
5. **Faturamento:**
   - existe conta de faturamento vinculada?
   - existe **alerta de orçamento** (por exemplo, R$ 50/mês)?
   - cotas diárias nas APIs de Maps?
6. **Builds EAS:** logs das builds recentes sem impressão de `google-services`
   ou de chave. O arquivo vai versionado, então não há variável secreta de
   build a vazar.
7. **No aparelho**, com o APK da homologação integrada:
   - o mapa desenha os tiles (`docs/release/manual-device-test-plan.md`,
     mapa da localização ao vivo);
   - o registro do push funciona (EXPO-PATCH-ANDROID-04 e o roteiro de push).

   Essa é a prova de que R1–R3 estão resolvidos para essa assinatura.

8. **Depois de 1–7**, triagem dos 2 alertas do Secret Scanning (ver R7).

Critério para distribuir: passos 1, 2, 3 e 7 OK. Se a distribuição for pela
Play Store, o SHA-1 da app signing key também precisa estar nas duas
restrições.
