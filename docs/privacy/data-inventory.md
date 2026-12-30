# Inventário de dados pessoais — SafeCircle

O que guardamos, onde, para quê, quem lê, por quanto tempo e quão sensível é
(Phase 11). Para cada campo sensível a regra do projeto exige saber por que
existe, quem lê, quem altera, quanto tempo fica e se aparece em logs,
analytics ou notificações — este documento é essa resposta.

Legenda de sensibilidade: **crítica** (segredo ou localização), **alta** (dado
pessoal identificável), **média** (dado de uso ligado a uma pessoa), **baixa**
(identificador técnico/operacional).

Regra transversal: **nenhuma** categoria abaixo vai para analytics (não há
analytics) nem para identificadores de publicidade (não existem). Logs só
carregam IDs e códigos; a lista de redaction está em
`apps/api/src/observability/request-context.ts`.

## Perfil

| Dado            | Tabela / coluna    | Finalidade                        | Quem acessa                                            | Retenção                 | Cleanup          | Sensibilidade | Compartilhamento externo |
| --------------- | ------------------ | --------------------------------- | ------------------------------------------------------ | ------------------------ | ---------------- | ------------- | ------------------------ |
| Nome            | `users.name`       | Identificar a pessoa para o grupo | Próprio usuário; membros dos mesmos grupos (listagens) | Enquanto a conta existir | — (ver exclusão) | alta          | Não                      |
| E-mail          | `users.email`      | Login; destinatário de convites   | Próprio usuário; **nunca** exibido a outros membros    | Enquanto a conta existir | —                | alta          | Não                      |
| Id do usuário   | `users.id` (UUID)  | Chave técnica                     | Toda a API (autorização); membros veem ids de membros  | Enquanto a conta existir | —                | baixa         | Não                      |
| Data de criação | `users.created_at` | Suporte                           | Próprio usuário                                        | Enquanto a conta existir | —                | baixa         | Não                      |

### Foto de perfil (ADR 0022)

| Dado                      | Tabela / coluna                                                                        | Finalidade                               | Quem acessa                                              | Retenção                                          | Cleanup                                    | Sensibilidade | Compartilhamento externo                                                  |
| ------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------ | ------------- | ------------------------------------------------------------------------- |
| Foto de perfil (opcional) | `user_profile_photos.content` (JPEG 256×256, ≤ 128 KiB, **sem EXIF/GPS**)              | Reconhecer a pessoa nas listas e no mapa | Própria pessoa; quem divide **agora** um grupo com ela   | Até a pessoa remover ou excluir a conta (cascade) | — (remoção pela pessoa; exclusão de conta) | alta          | Não (o Google Maps recebe só o bitmap do marcador, desenhado no aparelho) |
| Metadados da foto         | `user_profile_photos` (`media_type`, `width`, `height`, `byte_size`, `version`, datas) | Cache e concorrência (ETag)              | Própria pessoa; a versão aparece para membros dos grupos | Junto com a foto                                  | —                                          | baixa         | Não                                                                       |

Não guardamos a foto original, o nome do arquivo nem os metadados da câmera.
No aparelho, fotos de outras pessoas ficam **só em memória** e saem no logout.

## Senha

| Dado          | Tabela / coluna       | Finalidade | Quem acessa                                                                         | Retenção                 | Cleanup | Sensibilidade | Compartilhamento externo |
| ------------- | --------------------- | ---------- | ----------------------------------------------------------------------------------- | ------------------------ | ------- | ------------- | ------------------------ |
| Hash Argon2id | `users.password_hash` | Autenticar | Só o serviço de auth (verificação). Nunca em resposta, log, export, outbox ou audit | Enquanto a conta existir | —       | crítica       | Não                      |

A senha em claro existe só em memória durante o request de login/registro e é
redigida do log (`password`, `req.body.password`).

## Sessões e refresh tokens

| Dado                  | Tabela / coluna                                                              | Finalidade                                     | Quem acessa                                         | Retenção                                             | Cleanup           | Sensibilidade | Compartilhamento externo |
| --------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------- | ----------------- | ------------- | ------------------------ |
| Hash do refresh token | `auth_sessions.refresh_token_hash`                                           | Renovar sessão                                 | Só o serviço de auth. Nunca em resposta/export      | Sessão ativa: até 30 d de validade; encerrada: +30 d | `privacy:cleanup` | crítica       | Não                      |
| Hashes rotacionados   | `auth_refresh_token_history.token_hash`                                      | Detectar reuso de refresh (roubo/replay)       | Só o serviço de auth                                | Até `expires_at` (30 d após a rotação)               | `privacy:cleanup` | crítica       | Não                      |
| Metadados da sessão   | `auth_sessions.created_at/last_used_at/expires_at/revoked_at/revoked_reason` | Listar e revogar sessões; investigar incidente | Próprio usuário (sanitizado) via `GET /me/sessions` | Idem sessão                                          | `privacy:cleanup` | média         | Não                      |
| Access token (JWT)    | **não persistido**                                                           | Autenticar cada chamada                        | Só em memória no app; header redigido no log        | 15 min                                               | —                 | crítica       | Não                      |

Não guardamos IP nem User-Agent das sessões (anti-fingerprinting).

## Grupos, memberships e convites

| Dado                  | Tabela / coluna                                                      | Finalidade                               | Quem acessa                                                       | Retenção                                                                                              | Cleanup | Sensibilidade              | Compartilhamento externo                                                    |
| --------------------- | -------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------- | -------------------------- | --------------------------------------------------------------------------- |
| Nome do grupo         | `trusted_groups.name`                                                | Identificar o círculo                    | Membros                                                           | Enquanto o grupo existir                                                                              | —       | média                      | Não                                                                         |
| Foto do grupo (05.03) | `trusted_group_photos` (JPEG 256×256 ≤ 128 KiB, versão, quem enviou) | Reconhecer o grupo                       | Membros atuais (`GET` autenticado, `no-store`); nunca URL pública | Até OWNER/ADMIN remover ou o grupo ser excluído (cascade); conta de quem enviou excluída → autor nulo | cascade | média (pode conter rostos) | **Nunca** (só a versão em listas; nem push, realtime, outbox, audit ou log) |
| Membership e papel    | `group_memberships`                                                  | Autorização (a fronteira de privacidade) | Membros veem quem está no grupo e o papel                         | Enquanto durar                                                                                        | —       | alta                       | Não                                                                         |
| E-mail convidado      | `group_invitations.invited_email`                                    | Entregar o convite à conta certa         | OWNER/ADMIN do grupo (listagem) e o convidado                     | Sem prazo definido — **pendência** (ver retention-policy)                                             | —       | alta                       | Não                                                                         |
| Quem convidou         | `group_invitations.invited_by_user_id`                               | Contexto do convite                      | OWNER/ADMIN; **não** exposto ao convidado no export               | Idem                                                                                                  | —       | média                      | Não                                                                         |

## Alertas (SOS)

| Dado                               | Tabela / coluna                                 | Finalidade                                   | Quem acessa                                       | Retenção                           | Cleanup                                | Sensibilidade | Compartilhamento externo                                                    |
| ---------------------------------- | ----------------------------------------------- | -------------------------------------------- | ------------------------------------------------- | ---------------------------------- | -------------------------------------- | ------------- | --------------------------------------------------------------------------- |
| Alerta (status, tempos)            | `emergency_alerts`                              | O pedido de ajuda                            | Membros do grupo                                  | Sem prazo definido — **pendência** | —                                      | alta          | **Push**: só `type`, `alertId`, `groupId` (texto fixo; sem nome, sem local) |
| Modo de acionamento (ADR 0018)     | `emergency_alerts.activation_mode`              | SOS normal ou discreto                       | Só o criador (API e export); auditoria            | Junto com o alerta                 | —                                      | baixa         | **Nunca** (nem push, nem realtime); auditoria guarda `STANDARD`/`DISCREET`  |
| Localização inicial                | `alert_locations` (lat/long/accuracy)           | Onde o alerta foi acionado                   | Membros do grupo; criador (export)                | 30 d após o alerta encerrar        | `location:cleanup` / `privacy:cleanup` | crítica       | **Nunca** (nem push, nem realtime, nem outbox)                              |
| Etapas de escalonamento (ADR 0019) | `alert_escalation_steps` (etapa, prazo, status) | Reforços automáticos do SOS                  | Servidor; membros veem só o resumo (`escalation`) | Junto com o alerta (cascade)       | —                                      | baixa         | **Push**: texto fixo + `alertId`/`groupId`; nunca nome, local ou modo       |
| Confirmação humana (ADR 0019)      | `alert_acknowledgements.confirmed_at`           | Distinguir confirmação de "visto" automático | Membros do grupo; dono (export)                   | Junto com o alerta                 | —                                      | baixa         | Realtime: só IDs                                                            |
| Confirmações (acknowledgements)    | `alert_acknowledgements`                        | "Vi", "estou indo"                           | Membros do grupo                                  | Junto com o alerta                 | —                                      | média         | Realtime: só tipo e ids                                                     |

## Localização ao vivo (alerta e trajeto)

| Dado                                     | Tabela / coluna                                        | Finalidade                              | Quem acessa                                                      | Retenção           | Cleanup                               | Sensibilidade | Compartilhamento externo |
| ---------------------------------------- | ------------------------------------------------------ | --------------------------------------- | ---------------------------------------------------------------- | ------------------ | ------------------------------------- | ------------- | ------------------------ |
| Sessão de compartilhamento               | `alert_location_sessions`, `journey_location_sessions` | Quando a pessoa compartilhou            | Membros; dono (export, sem pontos)                               | 30 d após encerrar | `location:cleanup`, `journey:cleanup` | alta          | Não                      |
| Pontos (lat/long/accuracy/heading/speed) | `alert_location_updates`, `journey_location_updates`   | Trajetória durante a emergência/trajeto | Membros do grupo, **só durante e até 30 d**; **nunca** no export | 30 d após encerrar | idem                                  | crítica       | **Nunca**                |

Coleta só com sessão de compartilhamento explícita e sinal visível do sistema
(notificação fixa no Android, indicador azul no iOS; ADR 0015), com throttling; a
coleta para quando a sessão termina.

## Status de bateria e conectividade (ADR 0020)

| Dado                                               | Tabela / coluna                                                                                                                                                                                                                      | Finalidade                                                                               | Quem acessa                                                                      | Retenção                                                                                    | Cleanup                                                   | Sensibilidade | Compartilhamento externo                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------- | -------------------------------------------------------- |
| Última bateria (nível 0–100 ou nulo, carregamento) | `activity_device_status.battery_level/charging_state`                                                                                                                                                                                | Grupo saber se o celular de quem pediu ajuda ou está em trajeto ainda tem carga          | Membros atuais do grupo da atividade, só enquanto ela está aberta; dono (export) | Sobrescrita a cada envio; apagada ao encerrar, revogar ou sem renovação por 24 h            | varredura (1 min) e `privacy:cleanup` (`status_aparelho`) | média         | **Nunca** (nem push, nem realtime, nem log, nem métrica) |
| Última comunicação                                 | `activity_device_status.last_received_at` (servidor), `sample_captured_at`                                                                                                                                                           | Mostrar há quanto tempo não chega notícia do aparelho                                    | Idem                                                                             | Idem                                                                                        | Idem                                                      | média         | Realtime: só IDs                                         |
| Origem do compartilhamento                         | `activity_device_status.source_session_id`, `id` (opaco), `last_sequence`                                                                                                                                                            | Aceitar só o aparelho autorizado; anti-replay                                            | Só o servidor; o dono vê o próprio `shareId`                                     | Junto com o registro                                                                        | idem                                                      | baixa         | Não                                                      |
| Registro do compartilhamento                       | `activity_device_status.status/stop_reason/started_at/stopped_at`                                                                                                                                                                    | Mostrar "encerrado"; auditoria de consentimento                                          | Membros veem só "encerrado"; dono (export)                                       | 30 d após encerrar, ou com a atividade (cascade)                                            | `privacy:cleanup`                                         | baixa         | Não                                                      |
| Revogações pendentes (registro durável)            | expo-secure-store no aparelho (`safecircle.deviceStatusRevocations.<userId>.<0-7>`, blocos de ~1,8 KB; marcador `safecircle.deviceStatusRevocationsLost.<userId>` só com a sessão): `shareId`, atividade, sessão de origem, instante | Garantir que uma revogação feita sem conexão chegue ao servidor, mesmo com app encerrado | Só o aparelho e a conta; reenviado ao servidor como pedido de revogação          | Até o servidor confirmar ou a revogação se provar inaplicável; apagado na exclusão de conta | —                                                         | baixa         | Não                                                      |
| Preferência de compartilhamento automático         | expo-secure-store no aparelho (`safecircle.deviceStatus.<userId>`)                                                                                                                                                                   | Consentimento prévio (inclui SOS discreto)                                               | Só o aparelho; nunca vai ao servidor                                             | Até desligar ou desinstalar                                                                 | —                                                         | baixa         | Não                                                      |

Não coletado: SSID, BSSID, MAC, IMEI, número de série, operadora, tipo de rede,
IP em registros de telemetria, histórico de bateria. Só com consentimento do
dono e durante SOS `ACTIVE` ou trajeto `ACTIVE`/`OVERDUE`.

## Check-ins e trajetos

| Dado                         | Tabela / coluna                                 | Finalidade                                | Quem acessa                                                            | Retenção                                                                                         | Cleanup                      | Sensibilidade                        | Compartilhamento externo                                  |
| ---------------------------- | ----------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------- | ------------------------------------ | --------------------------------------------------------- |
| Check-in (prazo, status)     | `safety_checkins`                               | Rotina de segurança                       | Membros do grupo                                                       | 90 d após finalizar                                                                              | `checkin:cleanup`            | média                                | Push de vencimento: texto fixo + ids                      |
| Trajeto (previsão, status)   | `safe_journeys`                                 | Deslocamento monitorado                   | Membros do grupo                                                       | 90 d após finalizar                                                                              | `journey:cleanup`            | média                                | Push de atraso: texto fixo + ids                          |
| Destino textual              | `safe_journeys.destination_label`               | Contexto do trajeto ("casa da mãe")       | Membros do grupo; dono (export)                                        | Junto com o trajeto                                                                              | idem                         | **alta** (é endereço em texto livre) | **Nunca** em push, realtime, outbox, audit ou log         |
| Grupos do trajeto (ADR 0021) | `safe_journey_groups` (trajeto, grupo, horário) | Quem pode acompanhar o trajeto            | Dono (todos); cada membro só os grupos dele; dono (export: `groupIds`) | Junto com o trajeto; apagada na hora ao tirar o grupo; só vale enquanto o dono é membro do grupo | cascade de `journey:cleanup` | baixa                                | Push/realtime: só o `groupId` de um grupo do destinatário |
| Motivo do cancelamento       | `safe_journeys.cancel_reason`                   | `OWNER` ou `NO_GROUPS` (ficou sem grupos) | Dono e quem vê o trajeto                                               | Junto com o trajeto                                                                              | idem                         | baixa                                | Nunca em push                                             |
| Meio de transporte (05.03)   | `safe_journeys.transport_mode`                  | Contexto para quem acompanha (opcional)   | Dono e quem vê o trajeto; dono (export)                                | Junto com o trajeto                                                                              | idem                         | baixa                                | Nunca em push, realtime, outbox ou log                    |

## Locais Seguros (v1 — ADR 0017)

| Dado                                | Tabela / coluna                                                                   | Finalidade                                 | Quem acessa                                                                  | Retenção                                  | Cleanup                      | Sensibilidade | Compartilhamento externo                                      |
| ----------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------- | ------------- | ------------------------------------------------------------- |
| Local Seguro (nome, lat/long, raio) | `safe_places`                                                                     | Destino reutilizável do trajeto            | **Só o dono** (CRUD, export). Lista sem coordenadas; detalhe só para editar  | Até o dono excluir o local ou a conta     | Cascata na exclusão da conta | **crítica**   | **Nunca** (nem push, realtime, outbox, audit, log ou métrica) |
| Snapshot do destino no trajeto      | `safe_journeys.destination_latitude/longitude/radius_meters`, `destination_label` | Detectar entrada na área durante o trajeto | Servidor (detecção); dono (export). **Membros nunca recebem as coordenadas** | Junto com o trajeto (90 d após finalizar) | `journey:cleanup`            | **crítica**   | **Nunca**                                                     |
| Entrada na área                     | `safe_journeys.destination_area_entered_at`                                       | Avisar "chegou perto do destino" uma vez   | Membros do grupo                                                             | Junto com o trajeto                       | idem                         | média         | Push: nome da pessoa + nome do local + ids; realtime: só ids  |

A verificação de entrada acontece **somente** no servidor, ao receber um ponto
de um compartilhamento ao vivo de trajeto já ativo (ADR 0015). Não há geofence
no aparelho, `ACCESS_BACKGROUND_LOCATION` nem monitoramento fora de trajeto.

## Push devices

| Dado             | Tabela / coluna          | Finalidade                    | Quem acessa                                                                           | Retenção                                                        | Cleanup | Sensibilidade             | Compartilhamento externo                          |
| ---------------- | ------------------------ | ----------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------- | ------------------------- | ------------------------------------------------- |
| Expo push token  | `push_devices.token`     | Entregar notificação          | Só o handler de push, **no momento do envio**. Nunca em resposta, log, outbox, export | Enquanto o registro existir (inativo permanece) — **pendência** | —       | **crítica (operacional)** | **Sim**: enviado à Expo Push API (é a finalidade) |
| Plataforma       | `push_devices.platform`  | Formato da notificação        | Próprio usuário (export)                                                              | Idem                                                            | —       | baixa                     | Expo                                              |
| Id de instalação | `push_devices.device_id` | Rotacionar token do mesmo app | Próprio usuário                                                                       | Idem                                                            | —       | baixa                     | Não                                               |

O id de instalação é um UUID aleatório gerado pelo app — não é IMEI, Android
ID, MAC nem identificador de publicidade. Requisito de produção: banco com
**encryption at rest** (o token é a chave de um aparelho).

## Trilha de auditoria

| Dado                                                                          | Tabela / coluna | Finalidade                       | Quem acessa                                       | Retenção | Cleanup                             | Sensibilidade | Compartilhamento externo |
| ----------------------------------------------------------------------------- | --------------- | -------------------------------- | ------------------------------------------------- | -------- | ----------------------------------- | ------------- | ------------------------ |
| Evento (tipo, ator, alvo, grupo, resultado, requestId, metadata allow-listed) | `audit_events`  | Segurança, investigação, suporte | Só operador com acesso ao banco (não há endpoint) | 180 d    | `audit:cleanup` / `privacy:cleanup` | média         | Não                      |

Sem IP, sem User-Agent, sem coordenada, sem token, sem e-mail. `actor_user_id`
é `SET NULL` se o usuário for apagado.

## Outbox

| Dado                                                            | Tabela / coluna | Finalidade                   | Quem acessa                    | Retenção                                         | Cleanup                              | Sensibilidade | Compartilhamento externo |
| --------------------------------------------------------------- | --------------- | ---------------------------- | ------------------------------ | ------------------------------------------------ | ------------------------------------ | ------------- | ------------------------ |
| Evento pendente (tipo, ids, payload só de ids/flags, requestId) | `outbox_events` | Entrega confiável de efeitos | Só o worker e a CLI (operador) | PROCESSED 30 d; DEAD 90 d; PENDING até processar | `outbox:cleanup` / `privacy:cleanup` | baixa         | Não                      |

## Dados que **não** coletamos

- IP e User-Agent persistidos. O log da aplicação (`http_request_completed`) leva rota, status, duração, `userId` e `requestId`, sem IP nem User-Agent; o rate limit usa o IP só em memória. Os provedores de infraestrutura (Railway, para a API; Cloudflare, para o site) podem registrá-los nos próprios logs, com a retenção deles.
- Contatos do aparelho e agenda. A galeria **não** é lida: o seletor do sistema entrega só a foto que a pessoa escolher para o perfil (ADR 0022).
- Identificadores de publicidade ou de hardware.
- Localização em segundo plano.
- Analytics de uso.

## Pendências registradas

- **Exclusão de conta**: implementada na Phase 12 (`POST /me/delete-account`,
  com senha). Apaga perfil, sessões, histórico de refresh, push devices,
  alertas/check-ins/trajetos próprios (com localização, sessões ao vivo e
  confirmações sobre eles), confirmações próprias, convites enviados e para o
  e-mail, memberships e grupos em que a pessoa era a única. Auditoria fica
  anonimizada (`actor_user_id` nulo). Bloqueada enquanto houver grupo próprio
  com outros membros (transferir a propriedade) ou alerta/check-in/trajeto em
  andamento. Decisão por entidade no ADR 0013 §3.
- **Foto de perfil (ADR 0022)**: apagada junto com a conta (`ON DELETE
CASCADE`), e a prévia da exclusão informa `profilePhoto`. Cópias em backup
  seguem a retenção dos backups do banco. Incluída na exportação
  (`GET /me/privacy/export`) em Base64, já sem metadados.
- Prazos ainda não definidos estão marcados como **pendência** acima e
  consolidados em `retention-policy.md`.
- **Limpeza diária em produção**: até 2026-12-28 `privacy:cleanup` não
  estava agendado e havia dados além dos prazos. Em 2026-12-29 foi criado o
  serviço cron `privacy-cleanup` no Railway (`30 6 * * *` UTC; runbook em
  `docs/operations/limpeza-retencao.md`). A primeira execução, depois de
  backup validado e de simulação somente leitura aprovada pelo proprietário,
  removeu: localização de 2 alertas encerrados (11 pontos, 2 sessões, 2
  localizações iniciais), 3.704 pontos e 14 sessões de localização de
  trajetos, 9 trajetos (com 9 vínculos de grupo), 4.143 eventos processados da
  outbox, 11 sessões encerradas e 73 registros de refresh expirados. A
  varredura de bateria (a cada minuto, dentro da API) não depende do cron.
- **Prestadores**: hospedagem da API e do banco na Railway (região
  `us-west2`, Estados Unidos); push via Expo e Firebase Cloud Messaging; e-mail
  via Resend; site na Cloudflare; mapas pelo SDK do Google Maps no aparelho.

### Trajeto Seguro 2.0 (missão 05.03) — o que muda

- **Nada novo é coletado no GPS.** Velocidade, direção, precisão e altitude
  (quando o GPS informa) já faziam parte de cada ponto
  (`journey_location_updates` e `alert_location_updates`:
  `speed/heading/accuracy/altitude`) e são guardadas com ele (30 dias).
  A velocidade exibida é a mediana das velocidades do GPS nas leituras
  recentes; sem elas, a distância entre duas posições.
  Velocidade estimada, direção, distância percorrida e tempo de trajeto são
  **calculados na hora** (aparelho ou servidor) e **não são gravados** como
  histórico próprio.
- **Rota percorrida** (`GET /journeys/:id/live-location/route`): devolve os
  pontos já gravados, simplificados (até 500), em trechos, só com latitude,
  longitude e horário da captura. **Exposição maior:** antes, quem acompanhava
  via só os últimos 15 min (100 pontos). Agora vê o caminho desde o início do
  trajeto. São o mesmo público (dono e membros atuais dos grupos do trajeto) e
  os mesmos dados já compartilhados por opt-in. A rota some junto com os
  pontos, 30 dias após o encerramento.
- **Meio de transporte:** campo opcional, só apresentação. Entra na
  exportação. Some com o trajeto (90 dias após finalizar).
- **Data Safety:** sem tipo de dado novo. "Localização precisa" já é declarada
  como compartilhada com os grupos durante o trajeto. A política de
  privacidade deve mencionar que o grupo vê o **caminho percorrido durante o
  trajeto** (texto sugerido no relatório da missão; nada publicado).

### Exclusão de grupo e foto do grupo (missão 05.03)

- **Exclusão de grupo** (`DELETE /groups/:id`, só OWNER): exclusão **física**,
  a mesma que a exclusão de conta já aplica ao grupo de uma pessoa só (ADR 0012).
  - Vão em cascata: memberships, convites (os pendentes deixam de valer), foto,
    alertas, check-ins e trajetos **encerrados** do grupo, com seus pontos e
    sessões.
  - Fica bloqueada enquanto houver SOS, check-in ou trajeto em andamento.
  - Um trajeto que também está em outro grupo é preservado nesse outro grupo
    (ADR 0021).
  - A trilha de auditoria fica, sem vínculo ao grupo, só com contagens
    (`GROUP_DELETED`: membros e convites revogados).
- **Foto do grupo:** tratada como dado do grupo, não da pessoa.
  - Não entra na exportação individual: todos os membros podem vê-la e baixá-la
    no app enquanto ela existir.
  - Some ao ser removida ou com o grupo.
  - É processada no servidor (recorte, redução, JPEG novo **sem EXIF, GPS, XMP
    ou ICC**).
  - **Data Safety:** a foto do grupo cabe no mesmo tipo "Fotos" da foto de
    perfil. **Atenção (conferido na Play Console em 30/12/2026):** a ficha de
    Data Safety ainda **não foi preenchida**, então nenhum tipo está declarado,
    nem "Fotos". A proposta completa aguarda aprovação (missão 05.05).
  - Nenhuma permissão Android nova: o seletor de fotos do sistema dispensa
    acesso ao armazenamento; a câmera é pedida só no toque.
