# Threat Model — SafeCircle

Modelo de ameaças da API e do app (Phase 11). É um documento vivo: cada fase
que mexer em autenticação, autorização, localização ou infraestrutura deve
revisá-lo. Nenhuma linha abaixo afirma risco zero — a coluna **Risco residual**
existe justamente para o que fica.

Princípios que orientam toda mitigação (ADR 0012):

```
backend é autoridade · deny by default · least privilege
data minimization · defense in depth · fail secure
```

Nenhuma decisão do app mobile concede autorização. O app apresenta; o backend
decide.

---

## 1. Ativos

| Ativo                         | Onde vive                                        | Por que importa                                                    |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------------------ |
| Credenciais (senha)           | `users.password_hash` (Argon2id)                 | Takeover de conta = acesso ao grupo e à localização de terceiros   |
| Refresh tokens                | `auth_sessions.refresh_token_hash`, histórico    | Sessão longa (30 d); roubo = acesso persistente                    |
| Sessões / access tokens (JWT) | `auth_sessions`; JWT só em memória do app        | Autenticam toda chamada e o WebSocket                              |
| Grupos e memberships          | `trusted_groups`, `group_memberships`            | Definem QUEM pode ver QUEM — a fronteira de privacidade do produto |
| Alertas (SOS)                 | `emergency_alerts`                               | O pedido de ajuda em si; falso alerta ou supressão são graves      |
| Localização                   | `alert_locations`, `*_location_updates/sessions` | O dado mais sensível do sistema                                    |
| Push tokens                   | `push_devices.token`                             | Permitem enviar notificação a um aparelho específico               |
| Check-ins e trajetos          | `safety_checkins`, `safe_journeys`               | Rotina e deslocamento de uma pessoa                                |
| Trilha de auditoria           | `audit_events`                                   | Evidência em incidente; alvo de adulteração                        |
| Outbox                        | `outbox_events`                                  | Efeitos pendentes; contém IDs e correlação                         |
| Métricas                      | `/metrics`                                       | Revelam volume, topologia e horários de uso                        |
| Dados pessoais                | `users.name`, `users.email`, tudo acima          | Obrigação legal e de confiança                                     |

## 2. Atores

| Ator                                 | Capacidade                                                  |
| ------------------------------------ | ----------------------------------------------------------- |
| Usuário legítimo                     | Conta própria, aparelhos próprios                           |
| Membro malicioso de grupo            | Autenticado, membro, quer mais do que o papel permite       |
| Usuário autenticado sem membership   | Conta válida, tenta adivinhar/reutilizar IDs de outros      |
| Atacante anônimo                     | Rede, sem conta: força bruta, enumeração, DoS               |
| Atacante com token roubado           | Access ou refresh token de outra pessoa                     |
| Processo/instância comprometida      | Executa código dentro da API: lê banco, segredos em memória |
| Provedor externo indisponível/hostil | Expo Push fora do ar ou respondendo lixo                    |
| Dependência de terceiro comprometida | Pacote npm ou GitHub Action com código malicioso            |

## 3. Trust boundaries

```
┌──────────────┐  HTTPS / WSS (Bearer)  ┌──────────────┐   TCP (credencial própria)  ┌──────────────┐
│  App mobile  │ ─────────────────────► │  API Fastify │ ──────────────────────────► │  PostgreSQL  │
│  (SecureStore│ ◄───────────────────── │  + worker    │ ◄────────────────────────── │              │
│   p/ refresh)│                        │  outbox      │                             └──────────────┘
└──────────────┘                        └──────┬───────┘
                                               │ HTTPS (EXPO_ACCESS_TOKEN)
                                               ▼
                                        ┌──────────────┐
                                        │  Expo Push   │
                                        └──────────────┘

┌──────────────┐  push / PR / deploy futuro  ┌──────────────┐
│  GitHub / CI │ ──────────────────────────► │  build/deploy│
└──────────────┘                             └──────────────┘
```

Tudo que cruza uma fronteira é entrada não confiável — inclusive o header
`Origin`, o `X-Request-Id`, o `alg` do JWT e as variáveis de ambiente.

## 4. Ameaças, mitigações e risco residual

Legenda de risco: **A** alto · **M** médio · **B** baixo.

### 4.1 Credential stuffing

| Campo              | Conteúdo                                                                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **A** — senhas vazadas de outros serviços testadas contra `/auth/login`                                                                                                                                                           |
| Mitigação atual    | Rate limit por IP em `/auth/*` (10/min); Argon2id torna cada tentativa cara                                                                                                                                                       |
| Mitigação Phase 11 | Freio **por conta** (`LoginThrottle`): 5 falhas em 15 min bloqueiam a conta por 15 min, chave = hash do e-mail; backoff progressivo por IP; métrica `safecircle_auth_login_attempts_total{result}`; auditoria `AUTH_LOGIN_FAILED` |
| Risco residual     | **M** — o freio é por instância (réplicas multiplicam o teto); ataque muito lento e distribuído passa. Sem MFA nesta fase.                                                                                                        |

### 4.2 Força bruta em uma conta

| Campo              | Conteúdo                                                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **M**                                                                                                                                          |
| Mitigação atual    | Rate limit por IP; Argon2id (19 MiB, t=2)                                                                                                      |
| Mitigação Phase 11 | Freio por conta com bloqueio temporário (nunca lockout permanente: seria DoS contra a vítima); senha mínima de 12 caracteres para contas novas |
| Risco residual     | **B** — contas antigas podem ter 8 caracteres até trocarem a senha (troca de senha não existe ainda)                                           |

### 4.3 Enumeração de contas

| Campo              | Conteúdo                                                                                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **M** — descobrir quem usa o app é o primeiro passo de stalking                                                                                                                                                                                         |
| Mitigação atual    | Login devolve `INVALID_CREDENTIALS` tanto para e-mail inexistente quanto para senha errada; hash dummy equaliza o timing; convite não revela se o e-mail tem conta                                                                                      |
| Mitigação Phase 11 | Teste de timing na suíte; freio por conta responde o mesmo `RATE_LIMITED` do IP                                                                                                                                                                         |
| Risco residual     | **M** — `POST /auth/register` responde `EMAIL_ALREADY_IN_USE` (409): enumeração é possível via registro, limitada pelo rate limit. Decisão consciente: a alternativa (registro "cego" com e-mail de confirmação) exige envio de e-mail, fora do escopo. |

### 4.4 Roubo de token (access)

| Campo              | Conteúdo                                                                                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **A**                                                                                                                                                                                                          |
| Mitigação atual    | Access token curto (15 min); nunca em log (redaction); só em memória no app                                                                                                                                    |
| Mitigação Phase 11 | **Validação de sessão por requisição**: `sid` precisa apontar para sessão viva; revogar a sessão mata o access token na hora; `GET/DELETE /me/sessions`, `revoke-others`; WebSocket da sessão é fechado (4403) |
| Risco residual     | **B** — janela até o dono perceber e revogar; sem device binding                                                                                                                                               |

### 4.5 Replay de refresh token

| Campo              | Conteúdo                                                                                                                                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **A** — refresh vale 30 dias                                                                                                                                                                                                                               |
| Mitigação atual    | Rotação a cada uso (compare-and-swap); só o hash SHA-256 persistido; token aleatório de 256 bits                                                                                                                                                           |
| Mitigação Phase 11 | **Detecção de reuso**: hash antigo vai para `auth_refresh_token_history`; reaparecer fora da janela de graça (10 s) revoga a sessão inteira, audita `AUTH_REFRESH_REUSE_DETECTED`, incrementa `safecircle_refresh_reuse_detected_total`; resposta genérica |
| Risco residual     | **B** — atacante que rouba o token e o usa **antes** do dono ganha a sessão até o dono tentar renovar (aí a sessão morre para os dois)                                                                                                                     |

### 4.6 Session hijack

| Campo              | Conteúdo                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Risco              | **A**                                                                                                                    |
| Mitigação atual    | HTTPS obrigatório em produção (fora da API — ingress); Bearer, sem cookies (sem CSRF)                                    |
| Mitigação Phase 11 | Limite de 10 sessões ativas; listagem/revogação; `last_used_at` para o usuário reconhecer sessão estranha                |
| Risco residual     | **M** — TLS depende da infraestrutura; sem certificate pinning; sem fingerprint de aparelho (por decisão de privacidade) |

### 4.7 IDOR

| Campo              | Conteúdo                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **A** — trocar um UUID na URL e ver a localização de um estranho é o pior cenário do produto                                                                        |
| Mitigação atual    | Todo acesso a recurso passa por `loadAccessible*`/`requireMembership`: não-membro recebe **404** idêntico a inexistente; IDs são UUID v4                            |
| Mitigação Phase 11 | Suíte regressiva table-driven (`tests/security/authorization-matrix.test.ts`) cobrindo 31 endpoints × {externo, ex-membro}; `docs/security/authorization-matrix.md` |
| Risco residual     | **B** — endpoint novo sem entrar na matriz. Mitigação: a matriz é a lista de verificação de toda fase futura                                                        |

### 4.8 Escalada de privilégio / Broken Function Level Authorization

| Campo              | Conteúdo                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **M**                                                                                                                                                     |
| Mitigação atual    | `requireGroupRole`; único OWNER garantido por índice parcial; ADMIN não mexe em ADMIN/OWNER; criador/dono é o único que muda o próprio recurso            |
| Mitigação Phase 11 | Suíte BFLA: MEMBER → 403 em toda ação de OWNER/ADMIN e de autoria alheia; ADMIN não altera papéis; ninguém toca em push device ou sessão de outro usuário |
| Risco residual     | **B**                                                                                                                                                     |

### 4.9 Acesso de ex-membro

| Campo              | Conteúdo                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Risco              | **A** — quem saiu (ou foi removido) de um grupo familiar não pode continuar vendo localização                                              |
| Mitigação atual    | Autorização consulta membership a **cada** requisição (nada em cache no token); destinatários de push e realtime são resolvidos na entrega |
| Mitigação Phase 11 | Testes explícitos: ex-membro recebe 404 na requisição seguinte à saída, sem esperar token expirar                                          |
| Risco residual     | **B** — evento realtime já enfileirado antes da saída pode chegar (janela de segundos)                                                     |

### 4.10 WebSocket não autorizado

| Campo              | Conteúdo                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Risco              | **A** — canal que carrega eventos do grupo                                                                                                                         |
| Mitigação atual    | Bearer no handshake (mesmo `authenticate`); fechamento ao expirar o token (4401); limite de 5 conexões/usuário; heartbeat; backpressure; server-push only          |
| Mitigação Phase 11 | Sessão viva exigida; `Origin` fora da allow-list → 403; rate limit de handshake (30/min/IP); revogação de sessão fecha o socket (4403); frame > 1 KiB fecha (1009) |
| Risco residual     | **B**                                                                                                                                                              |

### 4.11 Resource exhaustion

| Campo              | Conteúdo                                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **M**                                                                                                                                                                                                                            |
| Mitigação atual    | Rate limit em auth/convites/check-ins/trajetos; throttling de pontos de localização; listas com teto fixo no servidor (sem `limit` do cliente); `maxPayload` do WS                                                               |
| Mitigação Phase 11 | `bodyLimit` global 256 KiB → 413; só `application/json` → 415; rate limit de handshake e de exportação; freio por conta com sweep de memória                                                                                     |
| Risco residual     | **M** — não há WAF nem proteção L3/L4 na API; DoS volumétrico é problema de infraestrutura. `POST /alerts` deliberadamente **não** tem rate limit (SOS), protegido pela regra de um ACTIVE por usuário/grupo e pela idempotência |

### 4.12 Reassociação indevida de push token

| Campo              | Conteúdo                                                                                                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **M** — receber notificações de emergência de outra conta                                                                                                                                      |
| Mitigação atual    | Registro só autenticado; `UNIQUE(token)`; token conhecido passa a pertencer ao usuário autenticado atual (troca de conta no mesmo aparelho); desativação só do próprio (`user_id` na cláusula) |
| Mitigação Phase 11 | Testes BFLA de push device; classificação de push token como dado sensível operacional (nunca em resposta, log, outbox ou export)                                                              |
| Risco residual     | **B** — quem tem sessão válida em um aparelho pode registrar o token daquele aparelho para si: é o comportamento desejado                                                                      |

### 4.13 Vazamento de localização

| Campo              | Conteúdo                                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Risco              | **A**                                                                                                                                                                                      |
| Mitigação atual    | Só membros do grupo leem; só o dono escreve; coordenadas nunca em log (redaction), push, realtime, outbox, audit ou métrica; retenção 30 d; coleta só em primeiro plano e sessão explícita |
| Mitigação Phase 11 | Suíte de privacidade varre outbox, auditoria e logs com marcadores; export inclui só a própria localização e nunca pontos ao vivo de ninguém                                               |
| Risco residual     | **M** — membro legítimo pode fotografar a tela; backup do banco sem criptografia exporia tudo (ver `docs/security/release-security-checklist.md`)                                          |

### 4.14 GPS spoofing

| Campo              | Conteúdo                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Risco              | **M** — dono do trajeto pode enviar posição falsa                                                                   |
| Mitigação atual    | Coordenadas validadas em faixa; `capturedAt` contra datas absurdas; throttling                                      |
| Mitigação Phase 11 | Nenhuma nova. Registrado como **risco residual aceito**: o backend não tem como provar que um ponto vem do GPS real |
| Risco residual     | **M** — inerente; o produto informa "onde a pessoa diz estar"                                                       |

### 4.15 Log injection

| Campo              | Conteúdo                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **B**                                                                                                                            |
| Mitigação atual    | Logs estruturados (JSON, Pino); `X-Request-Id` só se UUID; strings do usuário (nome, destino, nome do grupo) **não** são logadas |
| Mitigação Phase 11 | Teste confirma ausência de marcadores de nome/destino em logs; códigos de erro de conjunto fechado                               |
| Risco residual     | **B**                                                                                                                            |

### 4.16 Métricas expostas

| Campo              | Conteúdo                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------- |
| Risco              | **M** — volume, horários e topologia                                                     |
| Mitigação atual    | `/metrics` desligado por padrão; Bearer com comparação em tempo constante; labels sem ID |
| Mitigação Phase 11 | Produção **recusa subir** com `METRICS_ENABLED=true` sem `METRICS_TOKEN`                 |
| Risco residual     | **B**                                                                                    |

### 4.17 Adulteração de auditoria/outbox

| Campo              | Conteúdo                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **M**                                                                                                                       |
| Mitigação atual    | Usuário não escreve nas tabelas (nenhum endpoint); só o worker/serviços; auditoria via outbox (não se perde)                |
| Mitigação Phase 11 | CLI da outbox não edita payload; sem endpoint HTTP de replay; documentação de encryption-at-rest e least privilege do banco |
| Risco residual     | **M** — quem tem acesso ao banco altera tudo; não há assinatura/hash-chain da trilha (fora de escopo)                       |

### 4.18 SQL injection

| Campo              | Conteúdo                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Risco              | **A** se existir; **B** de existir                                                                                                                                                                                                                                                               |
| Mitigação atual    | Drizzle ORM com parâmetros; SQL bruto só em 6 pontos (claim `FOR UPDATE SKIP LOCKED`, `coalesce` de retenção ×2, `coalesce` de ordenação de sessões ×2, `select 1`, `attempt_count + 1`), todos com `sql` template do Drizzle referenciando colunas ou parâmetros; nenhuma concatenação de input |
| Mitigação Phase 11 | Revisão de todo `sql\`` registrada nesta seção; UUIDs validados por Zod antes de chegar ao banco                                                                                                                                                                                                 |
| Risco residual     | **B**                                                                                                                                                                                                                                                                                            |

### 4.19 SSRF

| Campo              | Conteúdo                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| Risco              | **B**                                                                                                         |
| Mitigação atual    | Um único `fetch` externo: Expo Push, URL **fixa no código** (`EXPO_PUSH_API_URL`); nenhuma URL vem de usuário |
| Mitigação Phase 11 | Inventário: superfície SSRF = zero URLs controladas pelo cliente                                              |
| Risco residual     | **B**                                                                                                         |

### 4.20 Supply chain

| Campo              | Conteúdo                                                                                                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **A** — um pacote npm ou action comprometida roda com tudo                                                                                                                                                                 |
| Mitigação atual    | `pnpm install --frozen-lockfile` no CI                                                                                                                                                                                     |
| Mitigação Phase 11 | Actions fixadas por **SHA de commit**; `permissions: contents: read`; Dependabot semanal (npm + actions); `pnpm security:audit` (high/critical) no CI; CodeQL; `ws` atualizado (GHSA-96hv-2xvq-fx4p); waivers documentados |
| Risco residual     | **M** — auditoria só pega vulnerabilidade **conhecida**; pacote malicioso novo não é detectado; `onlyBuiltDependencies` limita scripts de instalação                                                                       |

### 4.21 Vazamento de segredo

| Campo              | Conteúdo                                                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **A**                                                                                                                                                                                  |
| Mitigação atual    | `.env` no `.gitignore`; `.env.example` só com placeholders; redaction de `Authorization`, tokens, senhas                                                                               |
| Mitigação Phase 11 | Produção recusa segredo fraco/placeholder (`isWeakSecret`); mensagens de erro de configuração **nunca** imprimem o valor; checklist do repositório (secret scanning + push protection) |
| Risco residual     | **M** — as configurações do GitHub são manuais e não verificadas por código (ver `repository-security.md`)                                                                             |

### 4.22 Dependência vulnerável

| Campo              | Conteúdo                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Risco              | **M**                                                                                                             |
| Mitigação atual    | Nenhuma automatizada                                                                                              |
| Mitigação Phase 11 | `pnpm security:audit` falha o CI em high/critical; Dependabot; waivers com validade em `vulnerability-waivers.md` |
| Risco residual     | **B** — moderadas em ferramentas de build (esbuild via drizzle-kit, uuid via expo) aceitas com prazo              |

### 4.23 Retenção excessiva

| Campo              | Conteúdo                                                                                                                                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risco              | **M** — dado guardado é dado vazável                                                                                                                                                                                                                           |
| Mitigação atual    | Políticas por domínio (30/90/180 d) com scripts separados                                                                                                                                                                                                      |
| Mitigação Phase 11 | `pnpm privacy:cleanup` consolida tudo; sessões encerradas e histórico de refresh ganham prazo (30 d); `docs/privacy/retention-policy.md` define o que ainda não tem prazo                                                                                      |
| Risco residual     | **B** — a exclusão de conta existe desde a Phase 12 (ADR 0013 §3) e dá fim de vida a perfil, grupos próprios, alertas, confirmações e push devices. Ficam sem prazo próprio: convites processados e push devices inativos (pendência em `retention-policy.md`) |

### 4.24 Instância comprometida

| Campo              | Conteúdo                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| Risco              | **A**                                                                                                 |
| Mitigação atual    | Segredos só em env; nada em disco                                                                     |
| Mitigação Phase 11 | Documentação de least privilege do usuário do banco e de rotação de segredos (`incident-response.md`) |
| Risco residual     | **A** — quem executa código na API lê o que a API lê. Não há isolamento adicional nesta fase          |

### 4.25 SOS discreto (ADR 0018)

O SOS discreto é o mesmo `emergency_alert` com `activation_mode = DISCREET`.
Nenhum endpoint novo: a matriz de autorização (4.7) continua cobrindo as rotas.

| Ameaça                                       | Mitigação                                                                                                                               | Residual |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Acionamento acidental                        | Desligado por padrão; segurar ~2 s; ~3 s de "Enviando..." com Cancelar; teste do gesto sem efeito                                       | **B**    |
| Spam de SOS                                  | Índice único de um ACTIVE por (usuário, grupo) vale para os dois modos; sem rate limit, como no ADR 0004                                | **B**    |
| Replay / retry após timeout                  | Mesma chave + mesmo modo → mesmo alerta, sem novos efeitos; modo diferente → `IDEMPOTENCY_KEY_REUSED`; app reusa só a mesma intenção    | **B**    |
| Dois gestos simultâneos / concorrência       | Índice parcial no banco (um vence, os outros recebem `ALERT_ALREADY_ACTIVE`); `activatingRef` no app impede dois envios                 | **B**    |
| Usuário já com alerta ACTIVE                 | `409 ALERT_ALREADY_ACTIVE`; app mostra "Já existe uma solicitação ativa neste grupo." e recarrega                                       | **B**    |
| Ex-membro / externo consultando              | Mesmas checagens de membership: 404 em detalhe, lista vazia, 404 em acknowledge (testado em `discreet-sos.test.ts`)                     | **B**    |
| Brute-force de endpoints                     | UUID v4, 404 indistinguível, rate limits existentes; valores de `activationMode` fora da lista → 400                                    | **B**    |
| Push revelando a emergência ou a localização | Push idêntico ao SOS normal: texto fixo, sem modo, sem nome, sem coordenadas                                                            | **B**    |
| Modo usado como sinal de "menor gravidade"   | Modo só para o criador (`null` aos demais); push e realtime sem o modo; mesma UI de resposta para o grupo                               | **B**    |
| Coleta de localização escondida              | Discreto não liga localização ao vivo; ADR 0015 intacto; notificação fixa do foreground service nunca ocultada; sem background location | **B**    |
| Aparelho compartilhado                       | Preferência por usuário; o efeito de um acionamento é um alerta normal da conta logada                                                  | **M**    |
| Observador vendo a tela                      | Sem navegação automática nem tela vermelha; cartão neutro. A Home ainda mostra o botão SOS e o toque prolongado pode ser notado         | **M**    |
| App em segundo plano                         | Gesto só funciona com o app aberto; nada é armado em segundo plano; fechar o app durante a contagem não envia                           | **B**    |
| Uso como ferramenta de vigilância            | O modo muda só a apresentação no aparelho de quem pede ajuda; nada é escondido do grupo e nenhuma coleta nova existe                    | **B**    |

### 4.26 Escalonamento automático de SOS (ADR 0019)

Nenhum endpoint novo. Os reforços reaproveitam alerta, membership, outbox e
push existentes.

| Ameaça                                                             | Mitigação                                                                                                                          | Residual |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Reforço duplicado (ticks/instâncias concorrentes)                  | `UNIQUE (alert_id, step)`, `FOR UPDATE SKIP LOCKED`, transição condicional a partir de PENDING                                     | **B**    |
| Rajada quando a ENTREGA para (worker/provedor) e o scheduler segue | Handler só repassa a etapa solicitada mais recente; anteriores e retries obsoletos são descartados e o evento é encerrado          | **B**    |
| Reforço saindo depois de desativar o recurso                       | Handler lê o estado atual a cada entrega e descarta; scheduler encerra todas as etapas pendentes; reativar não as recria           | **B**    |
| Rajada após indisponibilidade                                      | Só a etapa vencida mais recente é solicitada; as anteriores ficam `SUPERSEDED`. Push de reforço expira em 5 min na outbox          | **B**    |
| Reforço depois de confirmação/encerramento                         | Interrupção na transação da ação + revalidação no handler na entrega. Push já aceito pelo provedor não pode ser retirado           | **M**    |
| Ex-membro recebendo reforço                                        | Destinatários carregados na entrega, só membros atuais; sem outro membro, `STOPPED_NO_RECIPIENTS`                                  | **B**    |
| Confirmação forjada por externo / IDOR                             | Mesma rota de acknowledgement: membership atual, criador não confirma, externo recebe 404                                          | **B**    |
| "Visto" automático parando o escalonamento                         | Só `explicit: true` ou tipos ativos confirmam; o VI de apps antigos não confirma (falha para o lado de mais avisos)                | **B**    |
| Exposição na tela bloqueada                                        | Textos fixos sem nome, local ou modo; payload só com IDs                                                                           | **B**    |
| Revelar o SOS discreto                                             | Reforço idêntico para STANDARD e DISCREET; modo fora de push, realtime e outbox                                                    | **B**    |
| Spam de notificações por abuso de SOS                              | Teto de 3 reforços por alerta; um ACTIVE por (usuário, grupo); ligado só por decisão operacional                                   | **B**    |
| Escalonamento retroativo inesperado ao ligar                       | Etapas só nascem na criação do alerta com o recurso ligado                                                                         | **B**    |
| Métricas/logs com PII                                              | Rótulos fechados (`step`, `outcome`); logs só com IDs; auditoria allow-listed                                                      | **B**    |
| Falsa sensação de segurança ("o grupo foi avisado")                | App diz "reforço solicitado" e avisa que não garante entrega, leitura ou atendimento; o SafeCircle não substitui serviços oficiais | **M**    |

### 4.27 Status de bateria e conectividade (ADR 0020)

Endpoints novos, iguais para alerta e trajeto: `POST .../device-status/start`,
`PUT .../device-status`, `POST .../device-status/stop` e
`GET .../device-status`. Recurso desligado por padrão
(`ACTIVITY_DEVICE_STATUS_ENABLED=false`).

| Ameaça                                                                         | Mitigação                                                                                                                                                                                                                                                                             | Residual |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| IDOR / externo lendo bateria de outra pessoa                                   | Mesma checagem de membership da atividade; externo, ex-membro e id inválido recebem o 404 da atividade                                                                                                                                                                                | **B**    |
| Membro (não dono) ativando, enviando ou revogando                              | Só o dono escreve; demais membros → 403                                                                                                                                                                                                                                               | **B**    |
| Outro aparelho da mesma conta misturando amostras                              | Origem = sessão de login (`sid` validado a cada requisição); outra sessão → 409; troca só explícita (`REPLACED`)                                                                                                                                                                      | **B**    |
| `shareId` vazado ou reutilizado                                                | `shareId` só vale com a sessão de origem e o dono; compartilhamento encerrado nunca volta a aceitar                                                                                                                                                                                   | **B**    |
| Replay ou amostra fora de ordem sobrescrevendo estado mais novo                | `sequence` estritamente crescente na mesma instrução do UPDATE; replay → `DUPLICATE` sem efeito                                                                                                                                                                                       | **B**    |
| Amostra atrasada renovando "última comunicação"                                | `capturedAt` com mais de 60 s → `TOO_OLD`; `last_received_at` é sempre o relógio do servidor                                                                                                                                                                                          | **B**    |
| Envio concorrente recriando dado depois de encerrar ou revogar                 | Encerramento marca STOPPED e apaga a amostra na mesma instrução; o UPDATE do envio espera o lock e reavalia `status='ACTIVE'`; ativação trava a atividade (`FOR SHARE`)                                                                                                               | **B**    |
| Abuso de frequência / DoS                                                      | 1 amostra aceita a cada 10 s por compartilhamento (banco) e 20 escritas/min por autor (memória, por instância); SOS e encerramento fora desses limites                                                                                                                                | **M**    |
| Coleta excessiva (SSID, IMEI, IP, operadora, histórico)                        | Corpo estrito (campo extra → 400); só nível, carregamento e horários; última amostra só, sem histórico                                                                                                                                                                                | **B**    |
| Vigilância permanente de membros                                               | Só durante SOS ACTIVE ou trajeto ACTIVE/OVERDUE, com consentimento do dono; sem painel na Home; encerrar apaga                                                                                                                                                                        | **B**    |
| Leitura enganosa ("desligou", "OFFLINE")                                       | Estados com relógio do servidor; STALE mostra "Última bateria informada" e explica causas possíveis; nunca usa a presença do visualizador                                                                                                                                             | **M**    |
| Bateria em push, log, métrica ou auditoria                                     | Nenhum push; realtime só com IDs; métricas com rótulos fechados; auditoria só ativação/encerramento                                                                                                                                                                                   | **B**    |
| Revelar o SOS discreto                                                         | Mesmo serviço para os dois modos; nada do modo na resposta, no evento ou na tela da Home                                                                                                                                                                                              | **B**    |
| Revogação feita offline não chega ao servidor                                  | Coleta para na hora; revogação gravada no registro durável (sobrevive a app encerrado e reinício) e reenviada no login, retorno ao app, reconexão e antes de ativar; amostra existente vira STALE em 2 min e some em 24 h                                                             | **M**    |
| Revogação antiga derrubando compartilhamento novo ou de outra sessão/conta     | Por compartilhamento: só o `shareId` revogado; do aparelho: `sourceSessionId` + `startedBefore`, sempre limitado ao próprio usuário; registro por conta; ativação bloqueada enquanto houver pendência                                                                                 | **B**    |
| Registro local de revogações expondo dados                                     | Só identificadores (sem bateria, localização, telemetria ou token), no expo-secure-store, por conta; apagado na exclusão de conta                                                                                                                                                     | **B**    |
| Descarte silencioso de revogações por falta de espaço (auditoria A)            | Blocos de ~1,8 KB (~60 pendências); excedente fica em memória e grava o marcador de durabilidade perdida; nada é descartado nem compactado com escopo maior                                                                                                                           | **B**    |
| 403/404 de proxy, rota ou falta de acesso apagando a intenção (auditoria C)    | Reenvio por `shareIds` com desfecho autoritativo por item, sem depender de acesso; qualquer erro mantém a pendência                                                                                                                                                                   | **B**    |
| Retomada automática recriando compartilhamento revogado (Codex P1)             | Retomada só restaura (`restoreShareId`): o servidor recusa com 409 sem criar; o app só confia em leitura posterior ao registro pronto e não retoma depois de ver revogação na tela                                                                                                    | **B**    |
| Revogação da conta A enviada com a conta B depois de troca de conta (Codex P2) | Conta e sessão capturadas quando a revogação começa; intenção gravada só para a conta original; conta vinculada conferida antes de cada pedido; pedido repetido depois de 401 só com token da mesma conta; renovação antiga descartada; servidor recusa `ownerUserId` diferente (409) | **B**    |
| Desligar "Bateria e conexão" com armazenamento lento ou falhando (Codex P1)    | Coleta para e revogação é registrada antes de gravar a preferência; marca durável de desligado independente da preferência; aviso quando nada pôde ser salvo                                                                                                                          | **B**    |
| Início automático atrasado ativando depois de parada ou revogação (Codex P1)   | Intenção registrada antes de ler a preferência; geração, conta, revogação e consentimento rechecados depois da leitura; reconexão só repete intenção viva da mesma conta                                                                                                              | **B**    |
| Operação assíncrona antiga derrubando ou adotando ativação nova (Codex P2)     | Geração, estado, compartilhamento e conta revalidados depois de cada espera; compartilhamento de resposta obsoleta só é decidido pela ativação em curso                                                                                                                               | **B**    |
| Revogação de uma conta aplicada/confirmada por outra (auditoria E)             | `ownerUserId` no pedido (409 se diferente) e resposta aplicada só se a conta do registro não mudou                                                                                                                                                                                    | **B**    |
| Falha do armazenamento local                                                   | Leitura falha → nada é retomado sozinho; escrita falha → revogação vale em memória, é tentada na hora e um marcador da sessão impede retomada depois de reiniciar; armazenamento totalmente indisponível + app encerrado offline = perda documentada; nunca bloqueia SOS              | **M**    |
| Recurso desligado com compartilhamentos ativos                                 | Varredura na subida e a cada minuto encerra como `DISABLED`; ler/enviar → 404; religar não restaura                                                                                                                                                                                   | **B**    |
| Telemetria atrasando ou impedindo o SOS                                        | Ativação só depois da resposta de `POST /alerts`, sem `await`; falhas isoladas; limites próprios                                                                                                                                                                                      | **B**    |

### 4.28 Trajeto Seguro Multigrupos (ADR 0021)

Um trajeto compartilhado com vários grupos (`safe_journey_groups`). Criação com
vários grupos atrás de `MULTI_GROUP_JOURNEYS_ENABLED=false`. Endpoints novos:
`DELETE /journeys/:journeyId/groups/:groupId` e `GET /journeys/capabilities`.

| Ameaça                                                                                                                              | Mitigação                                                                                                                                                                                                                                                                                                                         | Residual |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Incluir no trajeto um grupo de que não se é membro (IDOR na criação)                                                                | Membro atual de TODOS os grupos, verificado antes e de novo na transação (`FOR SHARE`); um grupo inválido recusa o pedido inteiro com o mesmo 404, sem dizer qual nem criar nada                                                                                                                                                  | **B**    |
| Vazamento de nome, id ou existência de outros grupos                                                                                | `groups` só com os grupos de quem pede (dono: todos); `groupId` exibido é sempre um grupo da pessoa; push e realtime levam o `groupId` de um grupo do destinatário                                                                                                                                                                | **B**    |
| Ex-membro ou grupo tirado continuando a ver trajeto, localização ou bateria                                                         | Acesso recalculado em cada leitura e entrega pelos grupos associados agora; remoção individual e perda de participação apagam a associação na hora                                                                                                                                                                                | **B**    |
| Associação antiga devolvendo acesso a um grupo de que a dona já saiu (dados anteriores à 0015; API anterior no ar durante o deploy) | Backfill só com participação atual; trajeto em andamento sem grupo autorizado cancelado (`NO_GROUPS`) na migration, com GPS e bateria encerrados; associação só vale com o dono membro (`journeyOwnerInGroup`) em toda leitura e entrega, inclusive histórico, outbox pendente e retries; reconciliação a cada ciclo do scheduler | **B**    |
| Notificação já entregue a quem depois perdeu a autorização                                                                          | Não é possível retirá-la do aparelho; nada novo é entregue (destinatários calculados na entrega)                                                                                                                                                                                                                                  | **M**    |
| Um grupo (ou o dono do grupo) encerrando o trajeto para os outros                                                                   | Só o dono do trajeto confirma, cancela ou tira grupos (demais → 403/404)                                                                                                                                                                                                                                                          | **B**    |
| Trajeto sem grupos com localização/bateria ainda ativas                                                                             | Remoção explícita do último grupo → 409; perda involuntária do último grupo cancela (`NO_GROUPS`) na mesma transação, encerrando sessão e status do aparelho; o app para o GPS local na hora                                                                                                                                      | **B**    |
| Exclusão de um grupo destruindo trajeto compartilhado com outros                                                                    | Gatilho reaponta o grupo principal antes da exclusão; exclusão de conta apaga um grupo por comando                                                                                                                                                                                                                                | **B**    |
| Notificação duplicada para quem está em vários grupos                                                                               | Destinatários deduplicados por pessoa (realtime) e por token (push) na entrega; retries at-least-once preservados                                                                                                                                                                                                                 | **B**    |
| Ampliação silenciosa de consentimento (bateria) para mais grupos                                                                    | Sem início automático com mais de um grupo; ativação manual com os grupos nomeados; localização continua opt-in por trajeto                                                                                                                                                                                                       | **B**    |
| UUID do grupo em maiúsculas na URL deixando trajeto ativo sem grupo (Codex P2)                                                      | Id normalizado antes de comparar na saída, remoção e lista do grupo; teste de regressão                                                                                                                                                                                                                                           | **B**    |
| Resposta antiga devolvendo à tela um trajeto já revogado (Codex P2)                                                                 | Geração de leitura no detalhe, na lista do grupo e na Home: só a resposta mais recente (ou de uma ação do dono) é aplicada                                                                                                                                                                                                        | **B**    |
| App parando o GPS de trajeto ainda aberto (corrida ACTIVE→OVERDUE, Codex P2)                                                        | Home só para a coleta local depois de o servidor confirmar o fim (ou 404); erro de rede mantém                                                                                                                                                                                                                                    | **B**    |
| Corrida entre remoções concorrentes ou criação e saída de grupo                                                                     | Trajeto travado (`FOR UPDATE`) na remoção; participações travadas (`FOR SHARE`) na criação; índice único por usuário mantido                                                                                                                                                                                                      | **B**    |
| App 0.1.0 (6) em vários grupos do trajeto                                                                                           | Formato legado intacto; evento chega uma vez com um dos grupos; a lista do outro grupo atualiza ao reconectar ou voltar ao app                                                                                                                                                                                                    | **M**    |

### 4.29 Foto de perfil e avatar no mapa (ADR 0022)

Foto opcional, normalizada (JPEG 256×256, ≤ 128 KiB, sem metadados), guardada em
`user_profile_photos`. Rotas: `GET/PUT/DELETE /me/profile-photo`,
`GET /me/profile-photo/capabilities` e `GET /users/:userId/profile-photo`.
Envio atrás de `PROFILE_PHOTOS_ENABLED=false`.

| Ameaça                                                               | Mitigação                                                                                                                                                                                                | Residual |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Ler a foto de quem não divide grupo (IDOR) ou enumerar contas        | Uma consulta exige grupo em comum **agora** (participação dos dois lados); mesmo 404 `PROFILE_PHOTO_NOT_FOUND` para sem acesso, sem foto, inexistente e id inválido                                      | **B**    |
| Ex-membro ou convidado pendente continuando a ver                    | Acesso recalculado em cada leitura; convite pendente não conta; app reconfirma ao receber `GROUP_MEMBERSHIP_CHANGED` e tira a foto em 404                                                                | **B**    |
| Foto vista ou copiada antes da perda de acesso/remoção               | Impossível retirar cópias já feitas; o app avisa na tela de edição; cache só em memória, descartado no logout e em até 10 min sem reconfirmação                                                          | **M**    |
| Vazamento de GPS/EXIF/identidade do aparelho na foto                 | Só a versão reprocessada é guardada; saída verificada sem EXIF/XMP/ICC; o app nem lê o EXIF (`exif: false`)                                                                                              | **B**    |
| Arquivo malicioso (SVG com script, executável disfarçado, polyglot)  | Formato pela assinatura, conferido com o decodificador; só JPEG/PNG/WebP estáticos entram; a saída é sempre um JPEG gerado do zero                                                                       | **B**    |
| Bomba de descompressão / esgotar memória ou CPU                      | Corpo ≤ 5 MiB (lido só depois da autenticação), ≤ 24 MP, lado ≤ 8192, `failOn: error`, tempo limite de 5 s, cache da libvips desligado, portão 2+4 por processo (503 quando cheio), 10 envios/min por IP | **B**    |
| Vulnerabilidade na libvips/sharp                                     | Versão atual fixada no lockfile; `security:audit` sem HIGH/CRITICAL; decodificação estrita                                                                                                               | **M**    |
| Envio atrasado recriando foto removida ou sobrescrevendo outra troca | `If-Match`/`If-None-Match` obrigatórios (428/412) sob trava da linha do usuário; o app descarta respostas antigas por conta e por pessoa                                                                 | **B**    |
| Envio concorrente com exclusão de conta                              | Mesma trava `FOR UPDATE` em `users`; depois da exclusão o token não vale (401) e a foto sai por cascade                                                                                                  | **B**    |
| Foto de outra conta aparecendo após troca de conta no aparelho       | Cache por conta, com época e abort; resposta atrasada descartada; teste de regressão                                                                                                                     | **B**    |
| Exposição em logs, auditoria, métricas ou erros                      | Nada de bytes, Base64, EXIF ou versão em logs e auditoria; teste de redação de logs cobre envio com EXIF/GPS, SVG e arquivo corrompido                                                                   | **B**    |
| Foto na tela de bloqueio / quebra da discrição do SOS discreto       | Nenhuma notificação leva foto ou URL; avatar só dentro do app, em telas que já mostram a pessoa                                                                                                          | **B**    |
| Foto enviada a terceiros (Google Maps)                               | Marcador desenhado no aparelho; o SDK recebe só o bitmap do marcador, nunca URL ou bytes                                                                                                                 | **B**    |
| URL pública ou permanente vazada                                     | Não existe: leitura só por rota autenticada, `private, no-store`, `Vary: Authorization`                                                                                                                  | **B**    |
| Conteúdo impróprio enviado como foto                                 | Sem moderação automática (sem análise de conteúdo nem reconhecimento facial, por decisão); visível só aos grupos da própria pessoa; remoção de membro corta o acesso                                     | **M**    |

## 5. O que este modelo NÃO cobre

- Segurança física do aparelho (aparelho desbloqueado nas mãos de terceiro).
- Engenharia social contra membros do grupo.
- Falsos alertas por usuário legítimo (problema de produto, não de segurança).
- Disponibilidade do provedor de push.
- Conformidade jurídica: controles técnicos não são, sozinhos, conformidade com LGPD ou lojas.

## 6. Revisão

Revisar este documento quando: entrar um endpoint novo (atualizar a matriz),
entrar uma integração externa (SSRF), mudar o modelo de sessão, ou antes de
cada release (checklist).
