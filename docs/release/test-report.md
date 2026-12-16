# Relatório de testes — SafeCircle 0.1.0-rc.1

O que foi executado, onde, com que resultado e qual evidência (Phase 12 §100).
Itens não executados estão marcados `NOT EXECUTED` com o motivo. Nenhum
resultado abaixo foi preenchido por dedução.

Ambiente de execução: Windows 10 (desenvolvimento), Node 22, PostgreSQL 17
local (cluster descartável, porta 5434), pnpm 10. CI: `ubuntu-latest`,
PostgreSQL 16 em container. Data: 2026-09-16.

## Suítes automatizadas

| Suíte                                                                 | Ambiente                          | Resultado                                                            | Evidência                      |
| --------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------- | ------------------------------ |
| API — integração (`pnpm --filter api test`)                           | local + CI                        | PASS — 39 arquivos, 503 testes                                       | saída do Vitest; CI da branch  |
| API — segurança (`tests/security/`, Phase 11)                         | local + CI                        | PASS — 151 testes (parte dos 503)                                    | idem                           |
| API — exclusão de conta (`tests/account-deletion.test.ts`)            | local + CI                        | PASS — 17 testes                                                     | idem                           |
| API — transferência de propriedade (`tests/groups-ownership.test.ts`) | local + CI                        | PASS — 5 testes                                                      | idem                           |
| API — shutdown realtime (`tests/realtime-shutdown.test.ts`)           | local + CI                        | PASS — 1 teste: `app.close()` fecha sockets com 1001/SERVER_SHUTDOWN | idem                           |
| Mobile — Jest/RNTL (`pnpm --filter mobile test`)                      | local + CI                        | PASS — 35 suítes, 195 testes                                         | idem                           |
| E2E API (`pnpm e2e:api`, processo real + banco descartável)           | local + CI                        | PASS — 8 arquivos, 21 cenários                                       | saída do Vitest E2E; CI        |
| Smoke API (`pnpm smoke:api`)                                          | local, API real em 127.0.0.1:3460 | PASS — 9 etapas em 402 ms                                            | saída do comando (rc-evidence) |
| Lint, format, typecheck, build                                        | local + CI                        | PASS                                                                 | `pnpm release:check`; CI       |
| `pnpm security:audit`                                                 | local + CI                        | PASS — 0 high/critical, 2 moderate com waiver                        | `vulnerability-waivers.md`     |
| CodeQL                                                                | CI (PR)                           | ver `rc-evidence.md`                                                 | Aba Security                   |
| `pnpm release:blockers`                                               | local + CI                        | PASS — BLOCKER 0, HIGH sem decisão 0                                 | `release-blockers.md`          |

## Cenários E2E da API (21)

| Arquivo                  | Cenários                                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.e2e.ts`            | registro→login→restauração→logout→login; revogar sessão derruba API e WS da outra sessão; reuso de refresh revoga sessão e fecha socket                                                                                 |
| `groups.e2e.ts`          | criar→convidar→aceitar→MEMBER→promover ADMIN→transferir propriedade; anti-IDOR de grupo                                                                                                                                 |
| `sos.e2e.ts`             | SOS ponta a ponta com dois "aparelhos", outbox (push noop + realtime + audit), ack, resolve; retry idempotente; externo 404                                                                                             |
| `checkin.e2e.ts`         | criar→ver→SAFE; vencimento acelerado pelo scheduler real (1 s) com realtime e push; retry idempotente                                                                                                                   |
| `journey.e2e.ts`         | criar→localização ao vivo (ponto sintético)→ARRIVED; atraso acelerado; atraso não vira SOS                                                                                                                              |
| `privacy.e2e.ts`         | exportação (sem segredos/terceiros); exclusão bloqueada por propriedade e desbloqueada por transferência; exclusão completa (reauth, socket 4403, login falha, dados removidos, auditoria anonimizada, outbox sem DEAD) |
| `outbox-recovery.e2e.ts` | worker desligado → backlog → restart da API com worker → entrega; WS reconecta e REST ressincroniza; dead-letter sintética (PAYLOAD_INVALID) com métricas                                                               |
| `observability.e2e.ts`   | /health, /ready sem topologia, X-Request-Id preservado/forjado, 404 uniforme, /metrics com famílias e sem ids; schedulers reais rodando                                                                                 |

## Ensaios operacionais executados (local, dados sintéticos)

| Ensaio                                                   | Resultado               | Números medidos                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migrations do zero (`0000`–`0010`)                       | PASS                    | 3.975 ms incluindo startup do tsx; 11 registros; 19 tabelas                                                                                                                                                                                                                                     |
| Reexecução idempotente das migrations                    | PASS                    | 2.214 ms, sem alterações                                                                                                                                                                                                                                                                        |
| Migration sobre dataset sintético restaurado             | PASS                    | 2.404 ms (no-op)                                                                                                                                                                                                                                                                                |
| Backup/restore (`pg_dump -Fc` / `pg_restore`)            | PASS                    | dump 320 KB em 292 ms; restore em 521 ms; contagens idênticas (users 24, groups 11, alerts 4, outbox 2.025, audit 900, sessions 27)                                                                                                                                                             |
| Queda do banco com API viva                              | PASS                    | `/ready` → 503 `database: fail`; `/health` → 200; após religar, `/ready` 200 em 1 s; alerta novo teve os 3 eventos da outbox PROCESSED                                                                                                                                                          |
| Restart da API com backlog na outbox                     | PASS (E2E)              | ver `outbox-recovery.e2e.ts`                                                                                                                                                                                                                                                                    |
| Retenção (`pnpm privacy:cleanup`)                        | PASS                    | 6 etapas, exit 0; teste de integração prova que ACTIVE é preservado                                                                                                                                                                                                                             |
| Carga moderada (`tests/load/api-load.mjs`, 30 VUs, 20 s) | PASS                    | 10.825 req em 20,8 s (520 req/s), 0 erros; p95: GET /alerts 56,6 ms, GET /groups 78,6 ms, GET /me/sessions 54,6 ms, POST /alerts 198 ms, login 436 ms (Argon2); séries de métricas 442→500 (rotas/status novos, não usuários); RSS 165→307 MB sob carga, 206 MB em repouso depois; `/ready` 200 |
| Graceful shutdown (SIGTERM)                              | PASS (E2E no CI, Linux) | socket 1001/`SERVER_SHUTDOWN`; logs `shutdown_started`/`shutdown_completed`; execução CI 35055568625                                                                                                                                                                                            |
| Exclusão de conta concorrente                            | PASS (integração)       | uma 204, outra 401; um único evento COMPLETED                                                                                                                                                                                                                                                   |

Graceful shutdown: no Windows o `kill` do processo não entrega SIGTERM (o
processo morre abrupto, socket 1006), então o caminho limpo não é observável
localmente. **No CI (Linux) o E2E de recuperação da outbox exige o caminho
limpo**: SIGTERM → socket fechado com 1001/`SERVER_SHUTDOWN` e logs
`shutdown_started`/`shutdown_completed` — verificado na execução CI
35055568625 (commit 55dccc8). Essa exigência encontrou um defeito real: o
`preClose` padrão do `@fastify/websocket` fechava os clientes sem status (1005)
antes do hub; corrigido com um hook `preClose` próprio registrado antes do
plugin (teste de integração `tests/realtime-shutdown.test.ts`).

## Bugfix RC — trajeto vencido e Voltar do Android (2026-12-15)

Ambiente: Linux (container de desenvolvimento), Node 22, PostgreSQL 16 local
descartável. Sem aparelho/emulador: os itens de device estão em
`manual-device-test-plan.md` §14 como `NOT EXECUTED`.

| Suíte                                      | Resultado                                                                                                                                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm validate`                            | PASS — API 43 arquivos / 536 testes; mobile 46 suítes / 255 testes; lint, format, typecheck, build                                                                                                                                                                       |
| `pnpm e2e:api`                             | PASS — 8 arquivos, 22 cenários (inclui atraso → OVERDUE → ARRIVED com outbox única)                                                                                                                                                                                      |
| `pnpm db:check` (com `DATABASE_URL`)       | PASS                                                                                                                                                                                                                                                                     |
| `pnpm release:blockers`, drizzle-kit check | PASS                                                                                                                                                                                                                                                                     |
| `pnpm security:audit`                      | FAIL — advisories high/critical publicados depois do último audit, em dependências transitivas (shell-quote, cross-spawn, node-forge, ws, zod, vite, sharp, brace-expansion, source-map-js). Lockfile não alterado por este bugfix; tratar em PR próprio de dependências |
| Maestro `android-back.yaml`                | NOT EXECUTED — sem emulador/aparelho                                                                                                                                                                                                                                     |

## Bugfix RC — check-in vencido (2026-12-15)

Causa raiz: igual à do trajeto. O backend já vencia o check-in (scheduler a
cada 15 s, update condicional, outbox na mesma transação). Mas o mobile fazia
uma única consulta REST ao zerar, antes do scheduler. Sem evento realtime, a
tela ficava em "Check-in ativo". A correção reutiliza `useDeadlineResync` e o
relógio do servidor, adiciona o estado intermediário "Prazo atingido" e evita
o texto "O prazo de venceu" quando o nome vem vazio.

| Suíte                      | Resultado                                                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm release:check`       | PASS — lint, format, typecheck, build; API 43 arquivos / 542 testes; mobile 47 suítes / 270 testes; `e2e:api` 22 cenários (check-in: ACTIVE → OVERDUE → SAFE, um evento por tipo); `db:check`, drizzle-kit check, `release:blockers` |
| `pnpm security:audit`      | PASS — 0 high / 0 critical (27 moderate, 5 low; ver `docs/security/vulnerability-waivers.md`)                                                                                                                                        |
| CHECKIN-OVERDUE-ANDROID-01 | NOT EXECUTED — exige aparelho; roteiro em `manual-device-test-plan.md` §15                                                                                                                                                           |

## Bugfix RC — localização ao vivo na mesma tela (2026-12-15)

Causa raiz: ao ativar, a tela fazia uma única leitura REST logo depois de
assinar o GPS, antes de existir qualquer posição. Daí em diante só o evento
realtime atualizava a tela. Sem esse evento (WebSocket caído ou atrasado), o
mapa ficava vazio até sair e voltar. A correção usa o ponto aceito pelo
backend (`onSent` do uploader) como estado local da própria tela, reconcilia
por REST no 1º envio e depois no máximo a cada 15 s, mostra "Obtendo
localização…" sem coordenada inventada e, após 30 s sem GPS, uma dica com
retomada. Backend inalterado. Comportamento em segundo plano confirmado como o
do ADR 0015 (serviço em primeiro plano, sem `ACCESS_BACKGROUND_LOCATION`);
docs desatualizadas que ainda diziam "só com o app aberto" foram alinhadas.

| Suíte                                 | Resultado                                                                                                                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm release:check`                  | PASS — lint, format, typecheck, build; API 43 arquivos / 542 testes; mobile 47 suítes / 279 testes; `e2e:api` 22 cenários; `db:check`, drizzle-kit check, `release:blockers` |
| `pnpm security:audit`                 | PASS — 0 high / 0 critical (27 moderate, 5 low)                                                                                                                              |
| LIVE-LOCATION-FIRST-RENDER-ANDROID-01 | NOT EXECUTED — exige aparelho; roteiro em `manual-device-test-plan.md` §16                                                                                                   |

## Bugfix RC 2 — mapa nativo, prazo de 10 min, modo avião (2026-12-15)

Mapa: a posição já estava na tela, mas o MapView nativo era montado na
transição "sem ponto" → 1º ponto e o comando de câmera saía antes do
`onMapReady`. No Android isso é descartado em silêncio (`MapView.java`:
`if (map == null) return;`) e o código marcava "já centralizou" mesmo assim. A
câmera agora só é aplicada depois do `onMapReady`, com a região pendente mais
recente, sem remontar o mapa a cada ponto. O mock de `react-native-maps` passou
a imitar o ciclo real (pronto assíncrono, filhos só depois de pronto, câmera
antes de pronto descartada).

Prazo: o valor já era convertido para minutos. A recusa vinha da borda: prazo
absoluto calculado com um relógio de até 30 s de atraso (`useNow(30_000)`), no
relógio do aparelho, e validado pelo servidor como `< 10 min` estrito no
instante em que recebe. Agora o prazo usa o relógio do servidor, é calculado no
toque em "Iniciar", tem margem de 15 s só no mínimo, e fica congelado com a
`Idempotency-Key` para retry após erro de rede.

| Suíte                                      | Resultado                                                                                                                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm release:check`                       | PASS — lint, format, typecheck, build; API 43 arquivos / 542 testes; mobile 47 suítes / 301 testes; `e2e:api` 22 cenários; `db:check`, drizzle-kit check, `release:blockers` |
| `pnpm security:audit`                      | PASS — 0 high / 0 critical (27 moderate, 5 low)                                                                                                                              |
| LIVE-LOCATION-FIRST-NATIVE-MAP-ANDROID-02  | NOT EXECUTED — exige aparelho; roteiro em `manual-device-test-plan.md` §17                                                                                                   |
| JOURNEY-CUSTOM-DURATION-ANDROID-01         | NOT EXECUTED — exige aparelho; §17                                                                                                                                           |
| LIVE-LOCATION-OFFLINE-RECONNECT-ANDROID-01 | NOT EXECUTED — exige aparelho; §17                                                                                                                                           |

## RC final — prazo pelo servidor e mapa nativo (2026-12-16)

Prazo: trajeto e check-in passam a ser criados com `durationMinutes`
(10..1440 / 5..1440, inteiro); o servidor calcula `expectedArrivalAt` / `dueAt`
com o próprio relógio (ADR 0016). Horário absoluto continua aceito como
legado. Idempotência pela intenção lógica.

Mapa: `onMapReady` só indica que o GoogleMap existe, não que os tiles foram
desenhados. O app não observava `onMapLoaded`, então "pronto mas em branco"
era indetectável e só "sair e voltar" (nova montagem) recuperava. Além disso,
um GoogleMap criado com contêiner 0×0 depende de `updateExtraData` para aplicar
os limites pendentes, que o `MapViewManager` do Fabric não chama. Correção:
MapView só montado com layout válido (> 0×0), watchdog de `onMapLoaded` (8 s,
só Android — no iOS o Apple Maps não emite `onMapLoaded` e vale o `onMapReady`)
com UMA remontagem automática, depois cartão de falha com "Abrir no app de
mapas" / "Tentar novamente"; instrumentação `[SafeCircle:map]` sem coordenadas.

| Suíte                                           | Resultado                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| API — journeys/checkins/schedulers              | PASS — 4 arquivos, 75 testes (limites, prazo exato, replay, 409, legado) |
| E2E — `journey.e2e.ts`, `checkin.e2e.ts`        | PASS — 7 cenários, inclusive `durationMinutes` = 10 / 5 vencendo         |
| Mobile — Jest/RNTL                              | PASS — 47 suítes, 310 testes                                             |
| Testes novos do mapa contra o componente antigo | FAIL — 5/5 (prova de que detectam o defeito)                             |
| JOURNEY-DURATION-SERVER-ANDROID-01              | NOT EXECUTED — exige aparelho; `manual-device-test-plan.md` §18          |
| CHECKIN-DURATION-SERVER-ANDROID-01              | NOT EXECUTED — exige aparelho; §18                                       |
| LIVE-LOCATION-NATIVE-RENDER-ANDROID-03          | NOT EXECUTED — exige aparelho; §18                                       |

## Locais Seguros v1 (2026-12-16)

Local Seguro (nome, ponto, raio 50..1000 m, até 20 por pessoa, owner-only)
como destino do Trajeto Seguro; entrada na área detectada no servidor uma vez
por trajeto, sem marcar ARRIVED (ADR 0017). Executado em contêiner Linux,
Node 22, PostgreSQL local descartável.

| Suíte                                                                   | Resultado                                                                                                              |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| API — `tests/safe-places.test.ts`                                       | PASS — 44 testes (CRUD, anti-IDOR, limite 20 + 25 criações concorrentes, validações, cascata, export, snapshot, borda) |
| API — suíte completa                                                    | PASS — 44 arquivos, 594 testes                                                                                         |
| Concorrência de pontos (6 simultâneos → 1 entrada), 3 execuções         | PASS                                                                                                                   |
| Mutação: sem `destination_area_entered_at IS NULL` no `UPDATE`          | FAIL no teste de concorrência (prova de que ele detecta o defeito); código restaurado                                  |
| E2E — `pnpm e2e:api` (inclui `safe-places.e2e.ts`, cenário de 9 passos) | PASS — 9 arquivos, 25 cenários                                                                                         |
| Mobile — Jest/RNTL                                                      | PASS — 50 suítes, 336 testes                                                                                           |
| `pnpm release:check` (lint, format, typecheck, testes, build, db, e2e)  | PASS                                                                                                                   |
| `drizzle-kit check` / `drizzle-kit generate`                            | PASS — sem mudanças pendentes; migration `0011` só com adições                                                         |
| `pnpm security:audit`                                                   | PASS — 0 high / 0 critical (5 low, 28 moderate; nenhuma dependência nova)                                              |
| `npx expo-doctor`                                                       | 18/21 — 2 checagens sem rede (`cdp.expo.dev` bloqueado no ambiente) e 9 pacotes Expo desatualizados (pré-existente)    |
| SAFE-PLACES-CRUD-ANDROID-01 / SAFE-PLACES-JOURNEY-ANDROID-01            | NOT EXECUTED — exige aparelhos; `manual-device-test-plan.md` §19                                                       |

## NOT EXECUTED — e por quê

| Item                                                          | Motivo                                                                                                                                                                             |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E2E mobile (Maestro, `apps/mobile/e2e/*.yaml`)                | Sem emulador/aparelho e sem Maestro no ambiente. Flows escritos com textos e `testID`s reais; não executados                                                                       |
| Push real (Android/iOS)                                       | Sem aparelho físico e sem `EXPO_ACCESS_TOKEN`/credenciais                                                                                                                          |
| Permissões (notificações, localização) em aparelho            | Sem aparelho                                                                                                                                                                       |
| GPS (disponível/desligado/precisão/stale/stop)                | Sem aparelho                                                                                                                                                                       |
| Foreground/background, tela bloqueada, ciclos repetidos       | Sem aparelho                                                                                                                                                                       |
| Offline/reconexão no app                                      | Sem aparelho (a parte de API — retry idempotente, reconexão de WS após restart — está no E2E)                                                                                      |
| Deep links em aparelho                                        | Sem aparelho                                                                                                                                                                       |
| Builds EAS (Android AAB, iOS)                                 | Sem credenciais Google Play/Apple — requer ação do proprietário. Android **APK de preview** gerado em 2026-09-16 (`expo-eas-apk-preview.md`), fora do escopo deste relatório do RC |
| Inspeção de bundle gerado                                     | Depende da build EAS; a inspeção estática do código mostra que o app lê apenas `EXPO_PUBLIC_*`                                                                                     |
| Acessibilidade, font scaling, timezone/clock skew em aparelho | Sem aparelho                                                                                                                                                                       |
| Bateria/memória em sessão prolongada no aparelho              | Sem aparelho                                                                                                                                                                       |
| Carga com k6                                                  | k6 não instalado; script em `tests/load/k6-api-load.js`; a carga foi medida com `api-load.mjs`                                                                                     |

## Conclusão

Automação e ensaios de servidor: **verdes e executados**. Validação de
plataforma: **pendente por ausência de aparelho e credenciais**. Classificação:
**RC PREPARED — DEVICE VALIDATION PENDING**.
