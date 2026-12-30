# Runbook operacional — SafeCircle API

Guia de plantão. Todos os comandos abaixo são seguros de executar e **nenhum
valor real de segredo aparece aqui**. Onde houver `<...>`, substitua pelo valor
do seu ambiente (nunca cole segredos em issues, tickets ou chats).

O SafeCircle é um app de segurança pessoal: uma indisponibilidade pode impedir
alguém de pedir ajuda. Priorize, nesta ordem: **SOS (alertas) > push > realtime

> check-in/trajeto > métricas/auditoria**.

---

## 1. Verificações rápidas

### Liveness — o processo está vivo?

```bash
curl -i http://<host>:<porta>/health
```

- `200 {"status":"ok"}` → o processo responde.
- Sem resposta / conexão recusada → o processo caiu ou não sobe. Ver §9.

`/health` **não** consulta o banco de propósito: uma oscilação do PostgreSQL não
deve fazer o orquestrador matar containers saudáveis.

### Readiness — esta instância pode receber tráfego?

```bash
curl -i http://<host>:<porta>/ready
```

- `200 {"status":"ok","checks":[...]}` → pronta.
- `503 {"status":"degraded","checks":[...]}` → **tirar do balanceador**. O array
  `checks` diz qual verificação falhou (`database` ou `startup`).

A resposta é intencionalmente pobre: não traz connection string, host nem
mensagem do driver. O detalhe está no log da instância.

---

## 2. Investigar um erro relatado por um usuário

O app mostra **Código de suporte** em falhas inesperadas. Esse código é o
`errorId` (ou, na falta dele, o `requestId`).

1. Peça o código ao usuário.
2. Procure no log:

```bash
grep '"errorId":"<codigo>"' /var/log/safecircle/api.log
grep '"requestId":"<codigo>"' /var/log/safecircle/api.log
```

Todo log de uma requisição carrega `requestId`, `method`, `route` (template) e,
quando autenticado, `userId`. O log de conclusão é o evento
`http_request_completed`, com `statusCode` e `durationMs`.

O cliente também pode propagar o seu próprio `X-Request-Id` (apenas UUID
válido; qualquer outro valor é substituído). A resposta sempre devolve
`X-Request-Id`.

**O que você NÃO vai encontrar no log, por decisão de projeto:** senha, hash,
access/refresh token, push token, coordenadas, corpo de requisições sensíveis.
Se algum desses aparecer, é um incidente de privacidade — ver §10.

---

## 3. Métricas

`/metrics` é **desabilitado por padrão**.

```bash
# Desabilitado (padrão): 404
curl -i http://<host>:<porta>/metrics

# Habilitado e protegido:
curl -i -H "Authorization: Bearer <METRICS_TOKEN>" http://<host>:<porta>/metrics
```

Configuração:

| Variável          | Efeito                                                           |
| ----------------- | ---------------------------------------------------------------- |
| `METRICS_ENABLED` | `false` (padrão): a rota não existe. `true`: rota registrada.    |
| `METRICS_TOKEN`   | Quando definido, exige `Authorization: Bearer`. Sem ele: aberto. |

Habilitar **sem** token só é aceitável quando a porta está em rede privada.
O token nunca aparece em log (o header `Authorization` é redigido).

Todas as métricas usam o prefixo `safecircle_`. Séries úteis no plantão:

| Métrica                                    | Para quê                               |
| ------------------------------------------ | -------------------------------------- |
| `safecircle_http_requests_total`           | Volume e taxa de erro (`status_class`) |
| `safecircle_http_request_duration_seconds` | Latência (p95)                         |
| `safecircle_realtime_connections`          | Conexões WebSocket abertas agora       |
| `safecircle_outbox_backlog`                | Efeitos esperando entrega (ver §7)     |
| `safecircle_outbox_backlog{status="dead"}` | Efeitos que desistimos de entregar     |
| `safecircle_background_tasks_pending`      | Fila em memória (residual; ver §6)     |
| `safecircle_push_failures_total`           | Falhas de push                         |
| `safecircle_scheduler_runs_total`          | Schedulers rodando                     |
| `safecircle_audit_failures_total`          | Auditoria falhando                     |
| `safecircle_auth_login_attempts_total`     | Logins por resultado (ver §15.3)       |
| `safecircle_refresh_reuse_detected_total`  | Reuso de refresh token (ver §15.2)     |
| `safecircle_security_rate_limited_total`   | Rate limit por grupo de rota           |

---

## 4. Falha de push

Sintoma: membros não recebem notificação de SOS, check-in vencido ou trajeto
atrasado.

1. Confira `safecircle_push_failures_total` e `safecircle_push_dispatch_total`
   (label `result`: `ok`, `partial`, `failed`).
2. Procure o evento no log:

```bash
grep '"event":"push_dispatch_failed"' /var/log/safecircle/api.log
```

3. Causas comuns:
   - **Provedor indisponível (Expo)**: `result="failed"` em lote. O alerta/
     check-in/trajeto **não** é revertido — o estado no banco está correto e o
     app mostra tudo ao abrir. Desde a Phase 10 o envio **é reagendado** pela
     outbox com backoff, até 8 tentativas ou 20 minutos. Ver §7.
   - **Token inválido**: `safecircle_push_invalid_tokens_total` sobe e o
     dispositivo é desativado automaticamente. Esperado quando alguém desinstala
     o app.
   - **Ninguém registrado**: `recipients: 0` no evento
     `push_dispatch_completed` — não é falha.

   - **Credencial recusada** (`push_credentials_rejected`): a Expo aceitou, mas o
     FCM/APNs recusou. **Nenhum push está chegando.** Confira a chave FCM V1 em
     expo.dev → projeto → Credentials. Prioridade máxima.
   - **Recibo com erro** (`push_receipt_failed`): veja `errorCode` e
     `safecircle_push_receipts_total` (`failed`, `unknown`).

`push_dispatch_completed` com `sent` quer dizer **aceito pela Expo**, não
entregue. O desfecho está em `push_deliveries` (ADR 0023):

```sql
SELECT status, error_code, count(*) FROM push_deliveries
 WHERE accepted_at > now() - interval '1 day' GROUP BY 1, 2;
```

Push **nunca** deve tornar a API not-ready: uma falha de push não bloqueia SOS.

Sucesso parcial de um lote repete o evento **só para quem falhou** (ADR 0023).
Exceção: o reforço de SOS, coberto pela etapa seguinte do escalonamento.

**SOS sem ninguém para avisar** (ADR 0024, issue #82): o log
`sos_no_eligible_recipients` e `safecircle_sos_notification_status_total`
(`NO_ELIGIBLE_RECIPIENTS`, `FAILED`) mostram SOS que o grupo não pôde receber.
O alerta continua ativo e quem pediu ajuda vê o aviso com o atalho para ligar.
Não há reenvio automático.

`UNCONFIRMED` (log `sos_notification_unconfirmed`) indica uma tentativa
interrompida (queda do processo no meio do envio) sem aceite registrado.
Investigue reinícios do container nesse horário. O estado só muda para
`FORWARDED`, se uma nova tentativa for aceita.

```sql
SELECT status, count(*) FROM alert_notification_statuses
 WHERE updated_at > now() - interval '1 day' GROUP BY 1;
```

---

## 5. Scheduler parado

Os schedulers de check-in (Phase 7) e trajeto (Phase 8) fazem polling a cada
15 s e marcam `OVERDUE` o que venceu.

Sintoma: check-ins/trajetos vencidos não mudam de estado e ninguém é avisado.

1. `safecircle_scheduler_runs_total{scheduler="checkins"|"journeys"}` deve subir
   continuamente. Sem incremento por mais de **2 intervalos** (~30 s), investigue.
2. Procure falhas:

```bash
grep '"event":"scheduler_item_effects_failed"' /var/log/safecircle/api.log
```

3. O estado vive no banco: **reiniciar a API recupera** os vencimentos pendentes
   na primeira execução. Nada se perde.
4. Desde a Phase 10 o scheduler apenas executa a transição de domínio; push e
   realtime do vencimento saem pela outbox, na mesma transação. Se o vencimento
   ocorreu e ninguém foi avisado, o problema está na entrega (§7), não aqui.
5. Limitação conhecida: o scheduler roda **dentro da API, em instância única**.
   Com várias réplicas cada uma faz polling, mas o `UPDATE` condicional garante
   que cada item vence uma vez só.

---

## 6. Tarefas em segundo plano acumulando

Desde a Phase 10 push, realtime e auditoria **não passam mais por aqui** — vão
para a outbox (§7). O runner em memória ficou para trabalho acessório, e
`safecircle_background_tasks_pending` deve oscilar perto de zero.

Crescimento contínuo indica tarefa acessória travando.

```bash
grep '"event":"background_task_failed"' /var/log/safecircle/api.log
```

As tarefas vivem **no processo**: se a API cair antes de concluí-las, não há
retry persistente. É exatamente por isso que os efeitos que importam saíram
daqui (ADR 0011). O encerramento limpo aguarda até 10 s pelas pendentes.

---

## 7. Outbox transacional

Desde a Phase 10, push, realtime e auditoria **não saem mais da requisição**:
são gravados na tabela `outbox_events` na mesma transação da mudança de domínio
e entregues depois por um worker. Detalhes e trade-offs no ADR 0011.

Consequência para o plantão: **efeito pendente não é efeito perdido**. Se o push
não saiu, o evento está no banco esperando — e é inspecionável.

A entrega é **at-least-once**. Um push pode chegar duas vezes; realtime e
auditoria são idempotentes por construção. Não existe exactly-once aqui.

### 7.1 Estado da fila

```bash
pnpm outbox:status
```

Saída: pendentes, em processamento, em dead-letter e a idade do pendente mais
antigo. As mesmas leituras em métricas:

| Métrica                                          | Leitura                               |
| ------------------------------------------------ | ------------------------------------- |
| `safecircle_outbox_backlog{status="pending"}`    | Efeitos esperando entrega             |
| `safecircle_outbox_backlog{status="processing"}` | Reivindicados agora por algum worker  |
| `safecircle_outbox_backlog{status="dead"}`       | Desistimos de entregar; exige decisão |
| `safecircle_outbox_oldest_pending_age_seconds`   | Há quanto tempo o mais antigo espera  |
| `safecircle_outbox_enqueued_total`               | Efeitos gravados, por tipo            |
| `safecircle_outbox_processed_total`              | Efeitos concluídos, por tipo          |
| `safecircle_outbox_retries_total`                | Reprocessamentos agendados            |
| `safecircle_outbox_dead_total`                   | Eventos que viraram dead-letter       |
| `safecircle_outbox_expired_total`                | Descartados por expiração (ver §7.6)  |

Em operação normal o backlog oscila perto de zero e a idade do pendente mais
antigo fica abaixo de poucos segundos.

### 7.2 Backlog crescendo

Sintoma: `safecircle_outbox_backlog{status="pending"}` sobe continuamente, ou a
idade do pendente mais antigo passa de ~60 s.

1. **O worker está ligado?** Procure no log de startup:

```bash
grep '"event":"outbox_worker_disabled"' /var/log/safecircle/api.log
grep '"event":"outbox_worker_started"' /var/log/safecircle/api.log
```

`outbox_worker_disabled` significa `OUTBOX_ENABLED=false`: os efeitos estão
sendo gravados e **ninguém está entregando**. Religue a variável e reinicie.

2. **O worker está falhando em ciclo?**

```bash
grep '"event":"outbox_worker_cycle_failed"' /var/log/safecircle/api.log
```

Normalmente é o banco: confira `/ready` e a conectividade.

3. **O destino está fora do ar?** Um pico de
   `safecircle_outbox_retries_total{event_type="PUSH_..."}` com backlog subindo
   indica provedor indisponível, não problema do worker. Ver §4.

4. **Vazão insuficiente**: se os retries não sobem e o backlog cresce mesmo
   assim, aumente `OUTBOX_BATCH_SIZE` ou `OUTBOX_CONCURRENCY`, ou suba mais uma
   instância — o claim usa `FOR UPDATE SKIP LOCKED` e vários workers sobre a
   mesma fila são seguros.

### 7.3 Dead-letter

Um evento vira `DEAD` quando esgota as tentativas da família (push 8, realtime
3, auditoria 12) ou quando falha de forma permanente (payload inválido, versão
desconhecida). Ele **para de ser tentado** e espera decisão humana.

```bash
pnpm outbox:list-dead
```

A saída traz id, tipo, número de tentativas e `last_error_code` — um código
curto de conjunto fechado, nunca stack trace nem resposta do provedor:

| `last_error_code`           | Significado                                   |
| --------------------------- | --------------------------------------------- |
| `PUSH_PROVIDER_FAILED`      | Expo recusou o lote inteiro, repetidamente    |
| `REALTIME_PUBLISH_FAILED`   | Hub indisponível na hora da publicação        |
| `AUDIT_INSERT_FAILED`       | Escrita da trilha falhando (investigar banco) |
| `PAYLOAD_INVALID`           | Bug: o evento nunca vai processar             |
| `UNSUPPORTED_EVENT_VERSION` | Evento antigo após mudança de contrato        |
| `UNKNOWN_EVENT_TYPE`        | Bug ou linha adulterada                       |
| `HANDLER_UNEXPECTED_ERROR`  | Exceção não prevista no handler               |

### 7.4 Reprocessar manualmente

```bash
pnpm outbox:retry-dead -- --id <uuid>
```

O evento volta para `PENDING` com as tentativas zeradas. O payload **não é
editável** por aqui — a CLI reprocessa o que foi gravado, não reescreve
histórico.

**Quando reprocessar:** a causa foi transitória e já passou (provedor voltou,
banco normalizou), e o efeito ainda faz sentido agora.

**Quando NÃO reprocessar:**

- `PAYLOAD_INVALID`, `UNKNOWN_EVENT_TYPE` ou `UNSUPPORTED_EVENT_VERSION`: é bug
  ou contrato quebrado. Reprocessar vai falhar de novo; corrija o código.
- Push de um alerta antigo: entregar um SOS de horas atrás assusta sem ajudar.
  Prefira deixar em `DEAD`.
- Realtime vencido: o app já ressincronizou via REST. Não há o que recuperar.
- Eventos `PENDING` ou `PROCESSING`: a CLI recusa de propósito. Reenfileirar
  trabalho que já está na fila cria processamento concorrente do mesmo efeito.

Reprocessar um push pode **duplicar** a notificação para quem já recebeu — o
lote inteiro é reenviado. Considere isso antes de reprocessar em massa.

### 7.5 Lease e worker morto

Um evento reivindicado fica `PROCESSING` com `locked_at`/`locked_by`. Se o
processo morre no meio, a linha fica nesse estado — e **isso se resolve
sozinho**: passado o lease (`OUTBOX_LEASE_MS`, padrão 60 s), o evento volta a
ser candidato no próximo claim.

Portanto: um punhado de `PROCESSING` logo após um restart é **normal**. Só
investigue se `safecircle_outbox_backlog{status="processing"}` ficar alto e
parado por vários minutos, o que sugere handlers travados em I/O externo.

Nunca "conserte" isso com `UPDATE` manual enquanto o worker estiver rodando.

### 7.6 Expiração

Push expira em 20 minutos e realtime em 5; auditoria **nunca** expira. Evento
expirado é encerrado sem executar o efeito e contabilizado em
`safecircle_outbox_expired_total`.

Isso é comportamento desejado, não falha: depois de um outage longo, entregar
notificações velhas em massa faz mais mal que bem. Um pico nessa métrica é o
sinal de que houve um outage — investigue a causa, não a expiração.

### 7.7 Quando reiniciar

Reiniciar a API é seguro do ponto de vista da outbox: nada se perde. O que
estava `PENDING` continua `PENDING`; o que estava `PROCESSING` volta pelo lease.

Reinicie quando o worker não estiver reivindicando (sem `outbox_event_claimed`
no log, backlog subindo) e o banco estiver saudável. O encerramento limpo para
de reivindicar eventos novos e aguarda até 10 s pelos handlers em andamento.

---

## 8. WebSocket (realtime)

| Métrica                                      | Leitura                  |
| -------------------------------------------- | ------------------------ |
| `safecircle_realtime_connections`            | Conexões abertas agora   |
| `safecircle_realtime_disconnects_total`      | Desconexões por `reason` |
| `safecircle_realtime_publish_failures_total` | Falhas ao publicar       |

Motivos de desconexão esperados: `closed`, `heartbeat_timeout`, `TOKEN_EXPIRED`
(o app renova e reconecta), `BACKPRESSURE`, `TOO_MANY_CONNECTIONS`.

O realtime é **notificação de mudança**, não fonte de verdade: mesmo com o
WebSocket fora do ar, o app funciona via REST (ao abrir, ao voltar ao primeiro
plano e ao puxar para atualizar). Não é incidente de severidade máxima.

---

## 9. Reinício e encerramento

O encerramento é gracioso e observável. Ao receber `SIGTERM`/`SIGINT`:

1. `shutdown_started`
2. schedulers param; WebSockets são fechados (código 1001)
3. tarefas em segundo plano são aguardadas (até 10 s)
4. o pool do PostgreSQL é fechado
5. `shutdown_completed` (ou `shutdown_timeout` se passar de 15 s — o processo
   sai com código 1)

```bash
grep -E '"event":"(application_starting|application_ready|shutdown_started|shutdown_completed|shutdown_timeout)"' \
  /var/log/safecircle/api.log
```

`application_ready` traz `environment`, `version` (`APP_VERSION`), `gitSha`
(`GIT_SHA`) e `metricsEnabled` — útil para confirmar **qual build** está no ar.

---

## 10. Suspeita de vazamento de dado sensível em log

Trate como incidente de privacidade.

1. Confirme com uma busca dirigida (em ambiente controlado):

```bash
grep -E '(latitude|longitude|passwordHash|ExponentPushToken|Bearer )' /var/log/safecircle/api.log
```

2. Se houver ocorrência real: rotacione o que vazou (token/segredo), restrinja o
   acesso ao log e abra a correção da redaction em
   `apps/api/src/observability/request-context.ts` (`REDACTED_LOG_PATHS`).
3. Adicione um teste em `apps/api/tests/log-redaction.test.ts` cobrindo o caso.

---

## 11. Comandos de manutenção

Todos leem `DATABASE_URL` do ambiente. Devem rodar periodicamente (cron diário).
Desde a Phase 11 basta agendar `pnpm privacy:cleanup`: ele encadeia as demais
políticas e nomeia a etapa que falhar (ver §15.8).

```bash
pnpm location:cleanup   # localização de alertas encerrados há mais de 30 dias
pnpm checkin:cleanup    # check-ins finalizados há mais de 90 dias
pnpm journey:cleanup    # localização de trajetos (30 d) e trajetos finalizados (90 d)
pnpm audit:cleanup      # eventos de auditoria com mais de 180 dias
pnpm outbox:cleanup     # outbox processada (30 d) e dead-letter (90 d)
pnpm privacy:cleanup    # TODAS as políticas acima + sessões/refresh (30 d), em uma execução
pnpm smoke:api          # smoke pós-deploy contra SMOKE_API_URL (Phase 12)
pnpm release:check      # verificações determinísticas do Release Candidate (Phase 12)
pnpm security:audit     # dependências com advisory high/critical (falha o CI)
```

Outros:

```bash
pnpm db:check           # conectividade com o PostgreSQL
pnpm --filter @safecircle/api db:migrate   # aplica migrations pendentes
```

Nenhum comando de retenção apaga entidades de domínio fora da sua política:
`audit:cleanup` toca **apenas** `audit_events`. `outbox:cleanup` **nunca**
apaga eventos `PENDING` ou `PROCESSING` — apagar trabalho pendente é perder
exatamente o que a tabela existe para proteger.

Operação da outbox (§7):

```bash
pnpm outbox:status                     # backlog e idade do pendente mais antigo
pnpm outbox:list-dead                  # eventos que exigem decisão humana
pnpm outbox:retry-dead -- --id <uuid>  # reenfileira UM evento DEAD
```

---

## 12. Sinais operacionais sugeridos

Rascunho inicial — não há alerting externo configurado nesta fase.

| Sinal                                                                 | Ação                            |
| --------------------------------------------------------------------- | ------------------------------- |
| 5xx acima de 2% por 5 min                                             | Investigar `errorId` recentes   |
| `/ready` falhando                                                     | Tirar do balanceador; ver banco |
| Scheduler sem execução por mais de 2 intervalos (~30 s)               | Ver §5                          |
| `safecircle_push_failures_total` muito acima do normal                | Ver §4                          |
| `safecircle_background_tasks_pending` crescendo continuamente         | Ver §6                          |
| `safecircle_audit_failures_total` > 0                                 | Auditoria degradada; ver log    |
| `safecircle_outbox_oldest_pending_age_seconds` > 60 s                 | Ver §7.2                        |
| `safecircle_outbox_backlog{status="dead"}` > 0                        | Ver §7.3                        |
| `safecircle_outbox_expired_total` subindo                             | Houve outage; ver §7.6          |
| `safecircle_refresh_reuse_detected_total` > 0                         | Ver §15.2                       |
| `safecircle_auth_login_attempts_total{result="rate_limited"}` em pico | Ver §15.3                       |
| `pnpm security:audit` falhando no CI                                  | Ver §15.6                       |

## 13. SLOs iniciais (rascunho)

Metas internas de trabalho, **não** garantia contratual:

- Disponibilidade da API: 99,5%
- p95 HTTP: < 500 ms nos endpoints comuns
- Atraso do scheduler: < 30 s em operação normal

---

## 14. Limitações conhecidas

- **Scheduler e realtime em instância única** (ADRs 0006, 0008, 0009).
- **Entrega at-least-once** (ADR 0011): um push pode chegar duas vezes.
  Realtime e auditoria são idempotentes; push não é.
- **Worker da outbox no mesmo processo da API** nesta fase: um pico de tráfego
  concorre com a entrega de efeitos.
- **Rate limit e freio de login por instância** (ADR 0012): com N réplicas o
  teto efetivo é N vezes maior.
- **Sem exclusão de conta** — RELEASE BLOCKER antes das lojas (§15.9, ADR 0012).
- **Sem troca de senha nem MFA**; enumeração possível via registro (409),
  limitada por rate limit.
- **TLS, encryption at rest e backups** são da infraestrutura, não desta API
  (`docs/security/release-security-checklist.md`).
- **Ordem de entrega não garantida** entre eventos da outbox. Nenhum efeito
  atual depende de ordem.
- **Falha de auditoria não desfaz a operação** de negócio, mas desde a Phase 10
  o evento é reprocessado até entrar na trilha (12 tentativas, sem expiração).
- **Localização ao vivo** começa só com o app aberto e continua com a tela
  bloqueada por serviço em primeiro plano (notificação fixa); fechar o app ou o
  sistema encerrar o processo para o compartilhamento (ADR 0015).
- **Escalonamento de SOS** (ADR 0019): reforço já aceito pelo provedor de push
  não pode ser retirado; confirmação, encerramento ou remoção de membro logo
  depois ainda podem conviver com uma notificação já exibida. O VI de apps
  antigos não interrompe os reforços.
- **Sem tracing distribuído, APM ou dashboards hospedados**: a correlação é por
  `requestId` no log e as métricas são expostas para coleta externa.

---

## 15. Segurança e privacidade

Roteiro completo em [`docs/security/incident-response.md`](../security/incident-response.md);
aqui, os atalhos de plantão. Prioridade: **SOS > push > realtime > check-in/trajeto

> métricas/auditoria** — conter nunca pode deixar alguém sem pedir ajuda.

### 15.1 Suspeita de takeover de conta

Sinais: usuário relata sessão que não reconhece; `AUTH_REFRESH_REUSE_DETECTED`
para o usuário; pico de `AUTH_LOGIN_FAILED` seguido de `AUTH_LOGIN_SUCCEEDED`.

1. Peça ao usuário para usar **"Sair dos outros aparelhos"** (o app chama
   `POST /me/sessions/revoke-others`). Se ele não conseguir, revogue pelo banco:

```sql
UPDATE auth_sessions
   SET revoked_at = now(), revoked_reason = 'USER_REVOKED_OTHERS', updated_at = now()
 WHERE user_id = '<uuid>' AND revoked_at IS NULL;
```

Efeito imediato: access tokens param de valer na próxima requisição e o
WebSocket cai (4403). 2. Confira a trilha do usuário: `SELECT event_type, created_at FROM audit_events
   WHERE actor_user_id = '<uuid>' ORDER BY created_at DESC LIMIT 50`. 3. Não há troca de senha ainda: oriente a não reutilizar a senha em outros
serviços e registre o caso.

### 15.2 Reuso de refresh token detectado

`safecircle_refresh_reuse_detected_total` subiu, ou o log tem
`auth_refresh_reuse_detected` com `sessionId`/`userId`.

- A API **já revogou** a sessão (`revoked_reason = 'REFRESH_REUSE'`) e
  auditou. Não é preciso agir para conter aquela sessão.
- Verifique se o usuário tem **outras** sessões ativas suspeitas
  (`GET /me/sessions` pelo próprio usuário, ou consulta ao banco) e, em
  dúvida, revogue todas (§15.1).
- Vários usuários ao mesmo tempo indica roubo em massa (aparelhos, proxy
  malicioso, vazamento de logs). Abra o roteiro de incidente.
- Um único evento logo após instabilidade de rede pode ser corrida fora da
  janela de 10 s — o usuário só precisa entrar de novo.

### 15.3 Credential stuffing / força bruta

Sinais: `safecircle_auth_login_attempts_total{result="invalid_credentials"}`
e `{result="rate_limited"}` em pico; `safecircle_security_rate_limited_total{route_group="auth"}`
subindo; muitos `AUTH_LOGIN_FAILED`.

- Os freios já atuam: por IP (10/min com backoff) e por conta (5 falhas → 15
  min). **Não** bloqueie contas manualmente: lockout permanente é uma arma
  contra a vítima.
- Os limites são **por instância**: com N réplicas o teto efetivo é N vezes
  maior. Se insuficiente, reduza `max` em `rate-limit.ts` e faça deploy.
- Ataque volumétrico é problema de infraestrutura (WAF/L4), não da API.

### 15.4 `/metrics` exposto indevidamente

- Produção não sobe com `METRICS_ENABLED=true` sem `METRICS_TOKEN`; se está
  exposto, ou o token vazou ou a porta está pública.
- Rotacione `METRICS_TOKEN` (no coletor e no ambiente) e feche a porta na
  rede. Se precisar, `METRICS_ENABLED=false` e redeploy.
- As métricas não contêm dado pessoal (labels de conjunto fechado), mas
  revelam volume e horários.

### 15.5 Segredo vazado

| Segredo             | Ação                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `JWT_ACCESS_SECRET` | Rotacionar e redeploy. Todo access token morre; o app renova pelo refresh sem o usuário perceber |
| Credencial do banco | Rotacionar no PostgreSQL e no ambiente; revisar `pg_stat_activity`                               |
| `METRICS_TOKEN`     | Rotacionar (§15.4)                                                                               |
| `EXPO_ACCESS_TOKEN` | Revogar na Expo e gerar novo; push fica degradado até o deploy; a outbox reprocessa              |

Segredo que apareceu em commit, issue, chat ou log está **comprometido**,
mesmo que apagado depois. Produção recusa segredo fraco/placeholder, então um
valor ruim falha no startup, não em silêncio.

### 15.6 Dependência vulnerável

- `pnpm security:audit` falhando no CI (high/critical) bloqueia o merge — é o
  comportamento esperado.
- Atualize a dependência. Só se não for possível, registre um waiver em
  [`docs/security/vulnerability-waivers.md`](../security/vulnerability-waivers.md)
  com impacto, mitigação e **data de expiração**. Sem waiver permanente.
- Alertas do Dependabot e do CodeQL ficam na aba Security do repositório.

### 15.7 Exportação de dados (`GET /me/privacy/export`)

- É do próprio usuário, autenticada, com rate limit de 5 por hora por IP.
- O conteúdo **não é logado**; só o evento `PRIVACY_EXPORT_REQUESTED` vai para
  a auditoria. Muitos eventos desses para um usuário em pouco tempo, junto
  com login estranho, é sinal de takeover (§15.1).
- Não existe exportação "por outro usuário" nem por operador via HTTP.

### 15.8 Retenção (`pnpm privacy:cleanup`)

```bash
pnpm privacy:cleanup      # encadeia localização, check-ins, trajetos, auditoria, outbox e autenticação
```

- Cron diário. Nunca apaga ACTIVE, PENDING ou PROCESSING.
- Saída por categoria e quantidade; exit code ≠ 0 nomeia a etapa que falhou
  e as demais rodam mesmo assim.
- **Durante um incidente, não rode**: apaga evidência. Espere o dump do §2 do
  roteiro de incidentes.
- Prazos em [`docs/privacy/retention-policy.md`](../privacy/retention-policy.md).

### 15.9 Exclusão de conta (Phase 12)

O bloqueador da Phase 11 foi resolvido: existe `POST /me/delete-account`
(com a senha atual) e a tela "Excluir minha conta" no app. Não há mais
RELEASE BLOCKER por este motivo.

- Pedido de exclusão que **não** passa: a resposta diz o quê resolver —
  `ACCOUNT_DELETION_BLOCKED_BY_GROUP_OWNERSHIP` (transferir a propriedade em
  `POST /groups/:id/transfer-ownership` ou remover os membros) ou
  `ACCOUNT_DELETION_BLOCKED_BY_ACTIVE_RESOURCES` (encerrar alerta, check-in ou
  trajeto em andamento). Nunca cancele a emergência de alguém para liberar a
  exclusão.
- O plantão **não** apaga contas por SQL: a rota é a única forma consistente
  (transação, bloqueios, auditoria anonimizada, WebSocket fechado). Se a
  pessoa não consegue usar o app, oriente pelo suporte; a decisão de produto
  para exclusão assistida fica para a Phase 13.
- Trilha: `ACCOUNT_DELETION_REQUESTED` e `ACCOUNT_DELETION_COMPLETED` com
  `target_id` = id da conta e ator nulo. Linhas antigas da pessoa ficam com
  `actor_user_id` nulo pelo prazo de retenção (180 d).
- Eventos da outbox que citavam a pessoa e ainda estavam PENDING são
  entregues anonimizados; não geram DEAD. Se aparecer DEAD com
  `AUDIT_INSERT_FAILED` logo após uma exclusão, é bug — abra incidente.

### 15.10 Release Candidate e E2E

```bash
pnpm release:check        # lint, format, typecheck, testes, build, audit, db, migrations, cobertura do CI, blockers, E2E
pnpm release:blockers     # bug bar: falha com BLOCKER em aberto ou HIGH sem decisão
pnpm e2e:api              # sobe a API real sobre banco descartável e roda 21 cenários
pnpm smoke:api            # 9 etapas contra uma API em execução (SMOKE_API_URL)
pnpm db:migrations:check  # journal, .sql e snapshots coerentes; schema.ts sem migration pendente
pnpm ci:coverage          # falha se alguma etapa do release:check não rodar no CI
pnpm e2e:reset && pnpm e2e:seed   # ambiente E2E zerado + contas sintéticas
```

**Cobertura do CI (issue #67).** Toda etapa obrigatória do `release:check`
roda também no workflow `.github/workflows/ci.yml`; a lista única fica em
`scripts/release-steps.mjs`, e `pnpm ci:coverage` (um passo do próprio CI)
reprova o workflow se faltar alguma, ou se houver `continue-on-error`,
`|| true` ou passo condicional. A comprovação local deixa de ser exigida
para o merge.

| Etapa                      | Onde roda no CI                            |
| -------------------------- | ------------------------------------------ |
| instalação com lockfile    | `pnpm install --frozen-lockfile`           |
| lint, format, typecheck    | `pnpm validate`                            |
| testes API + mobile, build | `pnpm validate`                            |
| auditoria (high/critical)  | `pnpm security:audit`                      |
| journal, snapshots, schema | `pnpm db:migrations:check`                 |
| drizzle-kit check          | `pnpm db:drizzle-check`                    |
| migrations em banco limpo  | `pnpm --filter @safecircle/api db:migrate` |
| db:check                   | `pnpm db:check`                            |
| E2E da API                 | `pnpm e2e:api`                             |
| bloqueadores de release    | `pnpm release:blockers`                    |
| cobertura do CI            | `pnpm ci:coverage`                         |

`db:migrations:check` não usa banco nem escreve no repositório: roda
`drizzle-kit generate` numa cópia temporária das migrations e reprova se ele
gerar algo ou não confirmar "nada a gerar" (inclusive quando pararia numa
pergunta de rename). Se reprovar por schema: `pnpm --filter @safecircle/api
db:generate` localmente, revisar e versionar a migration. Nunca editar uma
migration já aplicada para "passar" na verificação.

**Fim de linha das migrations.** O migrador grava em
`drizzle.__drizzle_migrations` o SHA-256 do `.sql` como ele está no disco de
quem faz o deploy. A regra `*.sql text eol=lf` do `.gitattributes` garante LF
em qualquer sistema. Antes dela, deploys feitos de um checkout do Windows
(`core.autocrlf=true`) gravaram o hash da versão CRLF da 0018, 0019 e 0020:
em produção esses três hashes não batem com o `sha256sum` do arquivo do Git, e
está tudo certo. O drizzle decide o que aplicar pela data (`created_at` contra
o `when` do journal), não pelo hash, então não há efeito funcional. Nunca
"corrigir" esses registros no banco nem editar as migrations para casar os
hashes. Para conferir uma migration aplicada, compare a data, ou o hash da
versão CRLF (`perl -pe 's/\n/\r\n/' arquivo.sql | sha256sum`, que reproduz
os hashes gravados: 0018 `d3e677b6…`, 0019 `8811dd74…`, 0020 `742f1b87…`). Num checkout antigo,
depois de puxar a regra, recrie os `.sql` uma vez (`rm apps/api/drizzle/*.sql
&& git checkout -- apps/api/drizzle/`) para que saiam com LF.

Depois de cada deploy/RC: `SMOKE_API_URL=https://<host> pnpm smoke:api`. Ele
cria e apaga uma conta sintética (`smoke.*@safecircle.test`) — não deixa
resíduo. Bloqueadores, evidências, plano de aparelho e rollback vivem em
`docs/release/`.

---

## 16. Escalonamento automático de SOS (ADR 0019)

Um SOS sem confirmação humana recebe até três reforços de push (padrão: 30, 60
e 120 s depois da criação). O recurso vem **desligado**. O SafeCircle continua
sendo apoio entre contatos de confiança e não aciona serviços oficiais.

### 16.1 Variáveis

| Variável                               | Padrão      | O que faz                                                   |
| -------------------------------------- | ----------- | ----------------------------------------------------------- |
| `SOS_ESCALATION_ENABLED`               | `false`     | Liga a criação de etapas em alertas **novos**               |
| `SOS_ESCALATION_STEPS_SECONDS`         | `30,60,120` | Três prazos crescentes (1–3600 s) desde a criação do alerta |
| `SOS_ESCALATION_POLL_INTERVAL_MS`      | `5000`      | Varredura das etapas vencidas (1000–60000 ms)               |
| `SOS_ESCALATION_RECONCILE_INTERVAL_MS` | `60000`     | Reconciliação de reforços encerrados sem desfecho (§16.6)   |

Valor inválido derruba a API no boot com a mensagem do campo, sem cair num
padrão silencioso. No boot, o log `sos_escalation_config` mostra `enabled` e
`stepsSeconds`.

### 16.2 Ativar, desativar, mudar intervalos

- **Ativar:** `SOS_ESCALATION_ENABLED=true` e reiniciar. Só alertas criados
  depois ganham etapas. Alertas já abertos **não** são escalonados
  retroativamente.
- **Desativar / interromper escalonamentos:** `SOS_ESCALATION_ENABLED=false` e
  reiniciar. Alertas novos não ganham etapas. No primeiro tick, **todas** as
  etapas pendentes viram `STOPPED_DISABLED`, sem envio. Reforços que estavam
  na fila da outbox, e seus retries, são descartados na entrega
  (`safecircle_sos_escalation_delivery_total{result="disabled"}`). O push
  original do SOS continua saindo. Só um reforço que o provedor já aceitou antes
  não pode ser retirado. Não precisa mexer no banco.
- **Reativar:** `SOS_ESCALATION_ENABLED=true` e reiniciar. Só alertas novos
  escalam. Etapas encerradas ou descartadas nunca são recriadas.
- **Mudar intervalos:** `SOS_ESCALATION_STEPS_SECONDS` e reiniciar. Vale para
  alertas novos. Os existentes mantêm os `due_at` já gravados.

Nunca mude essas variáveis em produção sem decisão de release registrada.

### 16.3 Diagnóstico

1. O scheduler roda? `safecircle_scheduler_runs_total{scheduler="sos_escalation"}`
   sobe a cada intervalo, mesmo com o recurso desligado.
2. Etapas vencidas paradas:

```sql
SELECT status, count(*), min(due_at)
  FROM alert_escalation_steps
 WHERE status = 'PENDING' AND due_at < now() - interval '1 minute'
 GROUP BY status;
```

Linhas aqui com o scheduler rodando indicam falha:
`grep '"scheduler":"sos_escalation"' api.log` e
`safecircle_scheduler_failures_total{scheduler="sos_escalation"}`. 3. O que aconteceu com um alerta (só IDs):

```sql
SELECT step, status, due_at, processed_at
  FROM alert_escalation_steps WHERE alert_id = '<uuid>' ORDER BY step;
```

4. Reforço `REQUESTED` e ninguém avisado: o problema está na entrega.
   `dispatched_at` preenchido significa repassado ao provedor. `discarded_at`
   significa descartado de propósito, e o motivo está em
   `safecircle_sos_escalation_delivery_total{result}` e no log
   `sos_escalation_push_discarded`. Os dois nulos por mais de 5 min indicam
   evento expirado ou parado na outbox: veja §4 (push) e §7 (outbox) com
   `event_type = 'PUSH_ALERT_ESCALATION'`. Se o evento já está encerrado
   (`PROCESSED` ou `DEAD`), a reconciliação (§16.6) grava o descarte sozinha
   em até um intervalo + 30 s.
   Depois de o worker ou o provedor voltar de uma pausa, é esperado ver as
   etapas antigas descartadas como `superseded` e só a mais recente repassada.
5. Recuperação após reinício: `safecircle_sos_escalation_step_delay_seconds`
   com valores altos e etapas `SUPERSEDED` indicam que a API voltou com prazos
   vencidos. A regra anti-rajada solicita só a etapa mais recente por alerta, e
   o log `sos_escalation_recovered_backlog` registra o primeiro caso.

### 16.4 Desfechos (`safecircle_sos_escalation_steps_total{outcome}`)

| Outcome         | Significado                                                  |
| --------------- | ------------------------------------------------------------ |
| `requested`     | Reforço enfileirado na outbox (não é entrega comprovada)     |
| `acknowledged`  | Interrompido por confirmação humana de um membro             |
| `closed`        | Interrompido porque o criador resolveu ou cancelou           |
| `no_recipients` | Interrompido: não há outro membro atual no grupo             |
| `disabled`      | Encerrado sem envio com o recurso desligado                  |
| `superseded`    | Pulado porque uma etapa posterior venceu junto (anti-rajada) |

### 16.5 O que NUNCA fazer

- Mudar a etapa para `REQUESTED` à mão para "forçar" um aviso: isso não
  enfileira push.
- Apagar linhas de `alert_escalation_steps` de alerta ativo para "parar"
  reforços: desative o recurso (§16.2) ou deixe a confirmação ou o encerramento
  agirem.
- Encerrar a emergência de alguém para parar notificações.
- Gravar `discarded_at` ou `dispatched_at` à mão: a tela não recebe realtime
  e as métricas ficam erradas. Quem regulariza é a reconciliação (§16.6).

### 16.6 Reconciliação de reforços sem desfecho (issue #62)

**O problema.** Quando o push de um reforço expira ou vai para `DEAD`, o worker
grava `discarded_at` e avisa os apps (`ALERT_ESCALATION_UPDATED`). Essa gravação
é melhor esforço: se o banco falhar naquele instante (log
`outbox_finalize_undelivered_failed`), a etapa ficaria `REQUESTED` sem desfecho
e a tela mostraria "na fila de envio" até alguém recarregar.

**O que a reconciliação faz.** A cada `SOS_ESCALATION_RECONCILE_INTERVAL_MS`
(padrão 60 s), em todas as instâncias, com o recurso **ligado ou desligado**:

1. Procura etapas `REQUESTED` sem `dispatched_at` e sem `discarded_at` cujo
   **próprio** evento `PUSH_ALERT_ESCALATION` (mesmo alerta, mesma etapa) está
   `DEAD` ou `PROCESSED` (sem desfecho = expirou) **há mais de 30 s** (carência
   para o caminho normal do worker agir primeiro).
2. Grava `discarded_at` com `UPDATE` condicional e enfileira um
   `ALERT_ESCALATION_UPDATED` por alerta, na mesma transação.
3. Lotes de `SCHEDULER_BATCH_SIZE`, no máximo 5 lotes por ciclo; o resto fica
   para o próximo, sempre do mais antigo para o mais novo.
4. Atualiza os gauges de etapas sem desfecho (abaixo).

Ela **nunca** envia push, cria etapa, mexe em `dispatched_at`, altera evento da
outbox ou reabre etapa encerrada. Um evento que **não existe mais** (apagado
pela retenção: 30 dias `PROCESSED`, 90 dias `DEAD`) não prova nada: a etapa
fica como está e aparece no gauge.

**Concorrência.** As linhas da etapa e do evento são travadas com
`FOR UPDATE ... SKIP LOCKED` (sem travar o alerta: nenhum ciclo com o
scheduler, que trava alerta → etapas). Duas instâncias, ou worker e
reconciliação, nunca gravam o mesmo descarte duas vezes: só quem grava publica
o realtime e conta a métrica. Um evento em `PROCESSING` (lease válido) ou
`PENDING` (retry) não é tocado. Um `outbox:retry-dead` concorrente espera a
trava do evento: se a reconciliação gravou antes, o reprocessamento vê a etapa
descartada e não reenvia (`already_finalized`); se o retry veio antes, o evento
deixa de estar encerrado e a reconciliação não age.

**Métricas.**

| Métrica                                                                          | Significado                                                      |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `safecircle_sos_escalation_reconciled_total{reason}`                             | Etapas regularizadas (`expired`, `dead`)                         |
| `safecircle_sos_escalation_delivery_total{result}`                               | Desfechos de entrega; um descarte conta uma vez, por quem gravou |
| `safecircle_sos_escalation_unreconciled_steps`                                   | Etapas `REQUESTED` sem desfecho há mais de 5 min 30 s            |
| `safecircle_sos_escalation_unreconciled_oldest_age_seconds`                      | Idade da mais antiga delas (0 se nenhuma)                        |
| `safecircle_scheduler_runs_total{scheduler="sos_escalation_reconciliation"}`     | Ciclos (`result`)                                                |
| `safecircle_scheduler_failures_total{scheduler="sos_escalation_reconciliation"}` | Ciclos que falharam                                              |

Limite de consistência: o contador sobe **depois** do commit. Se o processo
morrer entre os dois, o descarte está gravado e a métrica perde aquela unidade
(nunca conta a mais). Os gauges refletem o último ciclo de cada instância.

**Critérios de alerta operacional.**

- `safecircle_sos_escalation_unreconciled_steps > 0` por 3 ciclos seguidos:
  há etapas que a reconciliação não consegue provar encerradas (evento parado
  em `PENDING`/`PROCESSING` ou apagado). Diagnosticar com as consultas abaixo.
- `increase(safecircle_sos_escalation_reconciled_total[1h]) > 0`: o finalizador
  do worker falhou e a reconciliação corrigiu. Investigar a causa no banco
  (`outbox_finalize_undelivered_failed` no log).
- `increase(safecircle_scheduler_failures_total{scheduler="sos_escalation_reconciliation"}[15m]) > 2`.

**Consultas de diagnóstico** (só IDs e horários):

```sql
-- Etapas sem desfecho e o estado do próprio evento na outbox
SELECT s.alert_id, s.step, s.processed_at, o.id AS event_id, o.status,
       o.processed_at AS event_processed_at, o.dead_lettered_at, o.expires_at
  FROM alert_escalation_steps s
  LEFT JOIN outbox_events o
    ON o.event_type = 'PUSH_ALERT_ESCALATION' AND o.aggregate_id = s.alert_id
   AND (o.payload->>'escalationStep') = s.step::text
 WHERE s.status = 'REQUESTED' AND s.dispatched_at IS NULL AND s.discarded_at IS NULL
   AND s.processed_at < now() - interval '5 minutes 30 seconds'
 ORDER BY s.processed_at
 LIMIT 50;
```

- `o.status` `DEAD`/`PROCESSED`: a reconciliação resolve no próximo ciclo; se
  não resolver, ver `scheduler_failures_total` e o log.
- `PENDING`/`PROCESSING`: ainda em entrega ou retry: §7 (outbox).
- `event_id` nulo: o evento foi apagado pela retenção. Nada a enviar; a etapa
  é histórica e não afeta alertas ativos (o reforço só vale durante o SOS).
  Não gravar `discarded_at` à mão (§16.5).

**Procedimento.** Normalmente nenhum: a reconciliação corrige sozinha, um
intervalo depois do boot e a cada intervalo seguinte. Com o banco
instável, ela falha o ciclo, registra a falha e tenta no seguinte; não há
estado em memória a perder.

**Com o recurso desligado.** `SOS_ESCALATION_ENABLED=false` interrompe novas
entregas, mas a reconciliação continua: ela só corrige estado e nunca envia.
Reativar não recria etapas encerradas nem descartadas.

**Simular a falha (só em banco local ou de homologação, nunca em produção).**
É o que os testes automatizados fazem (`apps/api/tests/sos-escalation-reconciliation.test.ts`,
`apps/api/e2e/sos-escalation-reconciliation.e2e.ts`):

```sql
-- 1. O banco passa a recusar a gravação do descarte (simula a queda)
CREATE FUNCTION sim62_fail_discard() RETURNS trigger AS $$
BEGIN
  IF NEW.discarded_at IS NOT NULL AND OLD.discarded_at IS NULL THEN
    RAISE EXCEPTION 'falha simulada';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER sim62_fail_discard BEFORE UPDATE ON alert_escalation_steps
  FOR EACH ROW EXECUTE FUNCTION sim62_fail_discard();
-- 2. Faça um reforço expirar (ex.: atualize expires_at do evento
--    PUSH_ALERT_ESCALATION pendente para now()). O log mostra
--    outbox_finalize_undelivered_failed e a tela fica "na fila de envio".
-- 3. "Banco volta":
DROP TRIGGER sim62_fail_discard ON alert_escalation_steps;
DROP FUNCTION sim62_fail_discard();
-- 4. Em até um intervalo + 30 s: log sos_escalation_reconciled, a tela atualiza
--    sozinha e reconciled_total{reason="expired"} sobe 1.
```

## 17. Status de bateria e conectividade (ADR 0020)

Durante um SOS (normal ou discreto) ou um Trajeto Seguro, o dono pode
compartilhar com o grupo o nível de bateria, se está carregando e o horário da
última comunicação recebida pelo servidor. Só com consentimento; o recurso vem
**desligado**.

### 17.1 Variável e parâmetros

| Variável                         | Padrão  | O que faz                                          |
| -------------------------------- | ------- | -------------------------------------------------- |
| `ACTIVITY_DEVICE_STATUS_ENABLED` | `false` | Liga ativar, enviar e ler. Revogar funciona sempre |

Os limites (20%/10%, 30 s, 10 s, 120 s, 60 s, 24 h, 20 escritas/min por
autor) são constantes em `modules/device-status/device-status.config.ts`,
validadas no boot. No boot, o log `device_status_config` mostra `enabled`.

### 17.2 Ativar, desativar, reativar

- **Ativar:** `ACTIVITY_DEVICE_STATUS_ENABLED=true` e reiniciar. A migration
  `0014_activity_device_status` precisa estar aplicada (o container aplica no
  boot). Nada é coletado até alguém dar consentimento no app.
- **Desativar:** `false` e reiniciar. A varredura da subida encerra todos os
  compartilhamentos ativos (`stop_reason = 'DISABLED'`) e apaga as amostras.
  Ativar, enviar e ler passam a responder `404 DEVICE_STATUS_UNAVAILABLE`; o
  app esconde a seção e para de enviar. SOS e trajeto não mudam.
- **Reativar:** `true` e reiniciar. Nada volta: as pessoas precisam ativar de
  novo (o consentimento prévio no aparelho continua valendo para atividades
  **novas**).

Nunca mude a variável em produção sem decisão de release registrada.

### 17.3 Diagnóstico

1. Amostras chegam? `safecircle_device_status_updates_total{result="accepted"}`
   cresce. `rate_limited` alto indica cliente enviando rápido demais;
   `duplicate`/`too_old` altos indicam relógio ou rede ruins no aparelho;
   `rejected` indica compartilhamento já encerrado ou outra origem.
2. Encerramentos: `safecircle_device_status_shares_total{event=...}`
   (`activity_ended`, `stopped_by_user`, `replaced`, `signed_out`,
   `access_lost`, `disabled`).
3. Varredura: `safecircle_scheduler_runs_total{scheduler="device_status"}` e o
   log `device_status_sweep` (só contagens).
4. Estado de um compartilhamento (sem expor o nível em tickets):

   ```sql
   SELECT id, status, stop_reason, last_received_at, last_sequence
   FROM activity_device_status WHERE alert_id = $1 OR journey_id = $1
   ORDER BY created_at;
   ```

   "Sem atualização recente" é esperado com o app em segundo plano **sem**
   localização ao vivo: o envio para até a pessoa voltar ao app (ADR 0020 §8).

### 17.4 Revogação feita sem conexão

O app grava a revogação no aparelho (só identificadores) e a reenvia sozinho
quando a conexão volta, inclusive depois de fechado ou reiniciado. No servidor
ela aparece como `stop_reason = 'STOPPED_BY_USER'` no momento da reconexão, não
no momento do toque. Revogações reenviadas depois de um novo login chegam por
`POST /me/device-status/stop` com `sourceSessionId`/`startedBefore`. Não há
ação operacional; a amostra antiga fica STALE em 2 min e some em 24 h. O
reenvio do registro chega como `POST /me/device-status/stop` com `shareIds`;
`409 DEVICE_STATUS_ACCOUNT_MISMATCH` em volume indica troca de conta no
aparelho durante o reenvio (a intenção é mantida e reenviada pela conta certa).
`409 DEVICE_STATUS_NOT_RESTORABLE` é esperado: a retomada automática pediu um
compartilhamento que já não está ativo (revogado, encerrado ou trocado) e
nada foi criado; a pessoa precisa ativar de novo pelo botão.

### 17.5 Retenção

- Encerrar, revogar, sair do grupo, logout e troca de aparelho apagam a
  amostra na hora.
- Amostra sem renovação por 24 h é apagada pela varredura (a cada minuto) e
  por `pnpm privacy:cleanup` (etapa `status_aparelho`), que também remove
  registros encerrados há mais de 30 dias.

## 18. Trajeto Seguro Multigrupos (ADR 0021)

Um trajeto pode ser compartilhado com mais de um grupo. Continua sendo **um**
trajeto por pessoa, com um prazo, uma sessão de localização e um status do
aparelho.

### 18.1 Variável

| Variável                       | Padrão  | O que faz                                                                       |
| ------------------------------ | ------- | ------------------------------------------------------------------------------- |
| `MULTI_GROUP_JOURNEYS_ENABLED` | `false` | Permite CRIAR trajeto com mais de um grupo; ler e tirar grupos funcionam sempre |

O app pergunta em `GET /journeys/capabilities` (`{ multiGroup, maxGroups }`) e
só oferece vários grupos quando a resposta é `multiGroup: true`. Máximo de 10
grupos (`JOURNEY_MAX_GROUPS`).

### 18.2 Ativar, desativar

- **Ativar:** `MULTI_GROUP_JOURNEYS_ENABLED=true` e reiniciar. A migration
  `0015_multi_group_journeys` precisa estar aplicada (o container aplica no
  boot). Ela é só aditiva: cria `safe_journey_groups`, `cancel_reason`, o
  backfill (cada trajeto existente com o grupo de criação) e o gatilho
  `trusted_groups_repoint_journeys_before_delete`.
- **Desativar:** `false` e reiniciar. Criar com mais de um grupo passa a
  responder `409 MULTI_GROUP_JOURNEY_UNAVAILABLE` (o app volta a um grupo e
  explica). Trajetos já criados com vários grupos continuam visíveis por todos
  eles e ainda podem perder grupos.

### 18.3 Diagnóstico

```sql
-- Grupos de um trajeto (ordem do compartilhamento)
SELECT group_id, created_at FROM safe_journey_groups
 WHERE journey_id = '<id>' ORDER BY created_at, group_id;

-- Trajetos em andamento sem nenhum grupo (deve ser zero)
SELECT j.id FROM safe_journeys j
 WHERE j.status IN ('ACTIVE','OVERDUE')
   AND NOT EXISTS (SELECT 1 FROM safe_journey_groups g WHERE g.journey_id = j.id);

-- Associação de trajeto em andamento cujo dono já não é membro do grupo
-- (deve ser zero depois de um ciclo do scheduler)
SELECT g.journey_id, g.group_id FROM safe_journey_groups g
  JOIN safe_journeys j ON j.id = g.journey_id
 WHERE j.status IN ('ACTIVE','OVERDUE')
   AND NOT EXISTS (SELECT 1 FROM group_memberships m
                    WHERE m.group_id = g.group_id AND m.user_id = j.user_id);

-- Grupo principal fora da associação, havendo associação (deve ser zero)
SELECT j.id FROM safe_journeys j
 WHERE EXISTS (SELECT 1 FROM safe_journey_groups g WHERE g.journey_id = j.id)
   AND NOT EXISTS (SELECT 1 FROM safe_journey_groups g
                    WHERE g.journey_id = j.id AND g.group_id = j.group_id);
```

- Remoções: auditoria `JOURNEY_GROUP_REMOVED` (`source`: `owner` ou
  `membership_lost`); métrica `journey_transitions_total{transition="group_removed"}`.
- Cancelamentos por falta de grupo: `safe_journeys.cancel_reason = 'NO_GROUPS'`
  e auditoria `JOURNEY_CANCELLED` com `reason: no_groups`. Os da migration
  têm `source: migration` e nenhum ator.
- Reconciliação no deploy: o log `journey_groups_reconciled` (nível warn, só
  contagens `detached`/`attached`/`cancelled`) aparece quando a API anterior,
  ainda no ar depois da 0015, processou uma saída ou criou um trajeto. Fora do
  deploy, ele não deveria aparecer. Se aparecer, investigue o caminho que
  apagou uma participação sem passar por `leaveGroup`/`removeMember`.
  `journey_groups_reconcile_failed` indica erro na reconciliação; o vencimento
  continua rodando.

### 18.4 O que NUNCA fazer

- Apagar linhas de `safe_journey_groups` à mão num trajeto em andamento. Use
  o app (ou `DELETE /journeys/:id/groups/:groupId` como dono): o caminho do
  servidor trava o trajeto, nunca tira o último grupo e reaponta o principal.
- Apagar vários grupos num único `DELETE` manual. Apague um por comando, para o
  gatilho reapontar corretamente o grupo principal.
- Reinserir à mão uma linha de `safe_journey_groups` para "devolver" um
  trajeto a um grupo. Grupos só entram na criação, pela pessoa.
- Remover o índice `safe_journeys_unfinished_per_user_unique`: um trajeto não
  finalizado por pessoa continua sendo regra.

## 19. Foto de perfil e avatar no mapa (ADR 0022)

Foto opcional, normalizada no servidor (JPEG 256×256, ≤ 128 KiB, sem
metadados) e guardada em `user_profile_photos` (migration 0016, só adições).

### 19.1 Variável

| Variável                 | Padrão  | Efeito                                                                                                                                                                                                |
| ------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PROFILE_PHOTOS_ENABLED` | `false` | `true` libera envio e leitura; `false` → `PUT`/`GET` 404 `PROFILE_PHOTOS_UNAVAILABLE`, o app mostra só iniciais e não oferece a etapa no cadastro. `DELETE` continua funcionando. **Nada é apagado.** |

As demais flags (`SOS_ESCALATION_ENABLED`, `ACTIVITY_DEVICE_STATUS_ENABLED`,
`MULTI_GROUP_JOURNEYS_ENABLED`) não dependem desta.

### 19.2 Ativar, desativar

1. Aplicar a migration 0016 (já vem com o deploy; só cria a tabela).
2. Confirmar que a imagem da API tem o binário do sharp para a plataforma
   (`node -e "require('sharp')"` no container). O lockfile já inclui
   `@img/sharp-linuxmusl-x64` (Alpine).
3. Ligar `PROFILE_PHOTOS_ENABLED=true` e reiniciar. Conferir
   `GET /me/profile-photo/capabilities` → `enabled: true`.
4. Para desligar: `false` e reiniciar. Fotos existentes ficam guardadas e
   voltam ao religar. Quem quiser apagar a própria foto consegue com a flag
   desligada.

### 19.3 Diagnóstico

- **Logs**: `profile_photo_updated` (só o fato, sem tamanho nem versão). Erros
  de imagem aparecem como 415/422 por código, **nunca** com o conteúdo.
- **Auditoria**: `PROFILE_PHOTO_UPDATED` / `PROFILE_PHOTO_DELETED` (ator e
  alvo; sem metadados).
- **503 `PROFILE_PHOTO_BUSY`** frequente: fila de processamento cheia (2 em
  paralelo e 4 na fila, por processo). Olhar CPU; não aumentar os limites sem
  medir a memória.
- **429** no envio: 10 por minuto por IP (backoff exponencial).
- **Volume**: `SELECT count(*), pg_size_pretty(sum(byte_size)) FROM user_profile_photos;`
  (agregado; nunca selecionar `content`).
- "Não vejo a foto de X": a pessoa precisa dividir **agora** um grupo com X.
  Convite pendente não conta. O app reconfirma ao mudar a participação e,
  sem conseguir reconfirmar, volta às iniciais em até 10 min.

### 19.4 O que NUNCA fazer

- Selecionar, exportar ou logar `user_profile_photos.content` fora da
  exportação da própria pessoa.
- Criar URL pública ou de longa duração para fotos.
- Colocar foto (ou URL) em notificação push.
- Editar a linha à mão para "trocar" uma foto: use a API (a versão e a
  auditoria dependem dela).
