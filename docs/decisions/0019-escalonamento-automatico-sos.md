# ADR 0019 — Escalonamento automático de SOS

Status: proposto — 2026-12-23 (PR "feat: escalonamento automático de SOS")
Estende: ADR 0004 (alerta), ADR 0005 (push), ADR 0006 (realtime e
confirmações), ADR 0011 (outbox), ADR 0018 (SOS discreto)

## Problema

Um SOS gera um único push para o grupo. Se ninguém vê a notificação (aparelho
no silencioso, notificação perdida no meio de outras, celular no bolso), o
pedido de ajuda fica parado sem que o sistema faça mais nada. O app não sabe se
alguém está agindo, e a pessoa em risco pode não ter como acionar de novo.

O SafeCircle é uma ferramenta de apoio entre contatos de confiança. Ele **não
substitui** Polícia, SAMU, Bombeiros ou outros serviços oficiais de emergência,
e este recurso não muda isso.

## Decisão

### 1. Três reforços, programados pelo servidor

| Tempo desde a criação confirmada | Ação                               |
| -------------------------------- | ---------------------------------- |
| 0 s                              | Push original do SOS (sem mudança) |
| 30 s                             | 1º reforço                         |
| 60 s                             | 2º reforço                         |
| 120 s                            | 3º e último reforço                |

- Os prazos são configuráveis (`SOS_ESCALATION_STEPS_SECONDS`, padrão
  `30,60,120`).
- A contagem começa no `activated_at` gravado pelo servidor, não no aparelho.
- Vale igual para SOS STANDARD e DISCREET.
- Nenhum alerta novo é criado. Depois do 3º reforço o alerta continua ACTIVE
  até a pessoa encerrar. Nada é resolvido ou cancelado automaticamente.
- Não há SMS, WhatsApp, ligação nem contato com serviços externos.

### 2. Modelo persistente: `alert_escalation_steps`

Migration `0013_sos_escalation`, só aditiva:

- tabela `alert_escalation_steps` (`alert_id`, `step` 1–3, `due_at`, `status`,
  `processed_at`), com `UNIQUE (alert_id, step)`, `CHECK (step between 1 and 3)`,
  FK com `ON DELETE CASCADE` e índice parcial `due_at WHERE status = 'PENDING'`;
- enum `alert_escalation_step_status`: `PENDING`, `REQUESTED`,
  `STOPPED_ACKNOWLEDGED`, `STOPPED_CLOSED`, `STOPPED_NO_RECIPIENTS`,
  `STOPPED_DISABLED`, `SUPERSEDED`;
- coluna anulável `alert_acknowledgements.confirmed_at`.

As três etapas são inseridas **na mesma transação do alerta**, com
`due_at = now() + intervalo` (o mesmo `now()` do `activated_at`). Replay
idempotente não passa por esse caminho, então nunca reinicia a contagem.
Alertas criados antes do recurso, ou com ele desligado, não têm etapas e nunca
são escalonados retroativamente.

Alternativa descartada: colunas de "próxima etapa" em `emergency_alerts`. Uma
linha por etapa dá unicidade explícita no banco, histórico do que aconteceu com
cada reforço e um índice simples para a varredura.

### 3. Scheduler + outbox

- Um scheduler por polling (`SOS_ESCALATION_POLL_INTERVAL_MS`, padrão 5 s)
  reaproveita o motor dos schedulers de check-in e trajeto. Ele processa etapas
  `PENDING` vencidas em uma transação com `SELECT ... FOR UPDATE SKIP LOCKED`.
- Antes de solicitar o reforço, o servidor reconfere:
  1. alerta ainda ACTIVE;
  2. sem confirmação humana de um membro atual que não seja o criador;
  3. ao menos um outro membro atual no grupo.

  Se alguma condição falha, todas as etapas pendentes do alerta são
  interrompidas com o motivo.

- O reforço é gravado na outbox (`PUSH_ALERT_ESCALATION`) **no mesmo commit** da
  transição `PENDING → REQUESTED`, junto com realtime
  (`ALERT_ESCALATION_UPDATED`, só IDs) e auditoria. O worker da outbox entrega
  com a política de retry existente.
- Na entrega, o handler decide de novo, etapa por etapa (endurecimento
  2026-12-23). Ele **descarta sem enviar**, e marca o evento como processado
  para que nenhum retry volte, quando:
  - o recurso está desligado **agora**;
  - o alerta não está mais ACTIVE;
  - já existe confirmação humana;
  - **uma etapa mais nova do mesmo alerta já foi solicitada** (anti-rajada na
    entrega);
  - esta etapa já foi repassada antes (reprocessamento at-least-once).

  Os destinatários são os membros atuais no momento da entrega, então
  ex-membros não recebem.

- Cada etapa registra o desfecho da entrega: `dispatched_at` (repassada ao
  provedor, aceita para ao menos um aparelho) ou `discarded_at` (descartada).
  O descarte também vale quando nenhum aparelho aceita (ex.: todos os tokens
  inválidos) e quando o evento expira ou vai para DEAD na outbox: o worker
  chama um finalizador que grava o descarte. Um descarte é final, e reprocessar
  o evento à mão não reenvia. Todo desfecho gravado publica
  `ALERT_ESCALATION_UPDATED`, porque a tela não faz polling.
- O push de reforço tem validade de **5 min** na outbox, contra 20 min do push
  comum. Um reforço muito atrasado perde o sentido, e a etapa seguinte ou o
  alerta visível no app cobrem o caso.

O escalonamento não depende do app de quem pediu ajuda: depois do `201`, tudo
acontece no servidor.

### 4. Concorrência e falhas

| Situação                                                    | Comportamento                                                                                                                                                                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dois ticks / duas instâncias                                | `SKIP LOCKED` + update condicional a partir de PENDING: só um processamento solicita cada etapa                                                                                                              |
| Confirmação ao mesmo tempo que o processamento              | A confirmação atualiza as etapas PENDING na sua transação e espera o lock do scheduler. Ou a etapa já foi solicitada antes da confirmação, ou é interrompida. Nunca as duas coisas                           |
| Encerramento durante o processamento                        | Mesmo mecanismo (`STOPPED_CLOSED` na transação do resolve/cancel) + revalidação na entrega                                                                                                                   |
| Reinício da API ou do worker                                | Etapas e prazos estão no banco; o próximo tick retoma                                                                                                                                                        |
| Falha temporária do push                                    | Retry da outbox com backoff, dentro da validade de 5 min. O retry da etapa vigente segue; o de uma etapa já superada é descartado                                                                            |
| Servidor volta com várias etapas vencidas                   | **Só a etapa vencida mais recente é solicitada**; as anteriores viram `SUPERSEDED`. Um alerta nunca recebe uma rajada de reforços atrasados                                                                  |
| Entrega parada (worker ou provedor) e scheduler funcionando | As etapas 1, 2 e 3 são solicitadas no prazo e ficam na fila. Na volta, o handler só repassa a mais recente; as anteriores são descartadas (`discarded_at`). Dois workers concorrentes chegam à mesma decisão |
| Confirmação ou encerramento com a entrega parada            | Tudo o que estava na fila é descartado na entrega                                                                                                                                                            |

Exemplo: a API fica fora do ar dos 20 s aos 130 s. Ao voltar, as etapas 1, 2 e 3
estão vencidas. Só a 3ª ("SOS ainda ativo") é solicitada, e as duas primeiras
ficam `SUPERSEDED`. Se a volta for aos 70 s, a 2ª é solicitada, a 1ª fica
`SUPERSEDED` e a 3ª continua no prazo normal.

### 5. O que é "confirmação humana"

Reaproveita as respostas existentes (VI O ALERTA, ESTOU INDO AJUDAR, ACIONEI
EMERGÊNCIA), com uma distinção necessária:

- `GOING_TO_HELP`, `EMERGENCY_SERVICES_CONTACTED` e `ACKNOWLEDGED` sempre
  confirmam;
- `SEEN` só confirma quando vem com `explicit: true`, que o app novo envia ao
  tocar em VI O ALERTA;
- o "visto" automático que o app envia ao abrir a tela **não** confirma;
- entrega pelo provedor, abertura da notificação ou visualização automática
  também não confirmam.

**Compatibilidade com o versionCode 6:** o app atual manda o mesmo `SEEN` para o
visto automático e para o botão VI, sem `explicit`. O servidor não consegue
distinguir os dois. Por isso, o VI desse app **não** interrompe os reforços,
enquanto ESTOU INDO e ACIONEI EMERGÊNCIA interrompem. É o lado seguro: na dúvida,
mais reforços, nunca menos.

A confirmação grava `alert_acknowledgements.confirmed_at`, que nunca é apagado.
Só o criador encerra o próprio SOS (regra do ADR 0004 inalterada).

### 6. Ativação controlada

`SOS_ESCALATION_ENABLED` vem **desligado** por padrão. Com ele desligado, a API
se comporta exatamente como antes: nenhuma etapa é criada e as respostas trazem
`escalation: null`.

- **Ativar:** `SOS_ESCALATION_ENABLED=true` e reiniciar a API. Vale para alertas
  criados depois disso.
- **Desativar:** `SOS_ESCALATION_ENABLED=false` e reiniciar. A desativação é
  efetiva:
  - alertas novos não ganham etapas;
  - no primeiro tick, o scheduler encerra **sem envio** (`STOPPED_DISABLED`)
    **todas** as etapas pendentes, vencidas ou futuras;
  - reforços que já estavam na fila da outbox, e seus retries, são
    **descartados na entrega** (o handler lê o estado atual).

  O push original do SOS não é afetado, e o alerta continua ACTIVE até o criador
  encerrar.

- **Reativar:** `SOS_ESCALATION_ENABLED=true` e reiniciar. Vale só para alertas
  criados depois. Etapas `STOPPED_DISABLED` e reforços descartados são finais:
  **nunca** são recriados nem reenviados, porque etapas só nascem na criação do
  alerta.
- **Limitação inevitável:** um reforço que o provedor de push já aceitou antes
  da desativação não pode ser retirado.
- **Mudar os intervalos:** `SOS_ESCALATION_STEPS_SECONDS` (três inteiros
  crescentes, 1–3600) e reiniciar. Vale para alertas novos; os existentes
  mantêm os prazos gravados.

Detalhes operacionais em `docs/operations/runbook.md` §16.

### 7. Notificações

| Etapa | Título                       | Corpo                                                                                |
| ----- | ---------------------------- | ------------------------------------------------------------------------------------ |
| 1     | Alerta de segurança pendente | Uma solicitação de ajuda do seu grupo ainda aguarda confirmação.                     |
| 2     | SOS aguardando resposta      | Uma solicitação de ajuda continua sem confirmação. Verifique o alerta no SafeCircle. |
| 3     | SOS ainda ativo              | O alerta de segurança continua ativo e aguarda uma resposta.                         |

- Mesmo canal (`emergency`) e mesmo payload de navegação do SOS
  (`type: EMERGENCY_ALERT`, `alertId`, `groupId`). O app atual abre o alerta
  certo ao tocar, sem atualização.
- Sem nome, localização, modo de acionamento (nunca "discreto") e sem prometer
  entrega ou atendimento. Respeita as configurações de notificação do aparelho.

### 8. App

A tela de detalhes mostra o "Acompanhamento do alerta" calculado pelo servidor,
com três níveis que nunca se confundem:

1. **na fila de envio** (`REINFORCEMENT_QUEUED`): reforço registrado, ainda não
   repassado;
2. **repassado ao serviço de notificações** (`REINFORCEMENT_DISPATCHED`):
   aceito pelo provedor para ao menos um aparelho, com quantidade e horário do
   último repasse;
3. **confirmação recebida** (`CONFIRMED`): resposta de um membro, com quem e
   quando.

O texto avisa que repassar ao serviço não garante entrega, visualização ou
atendimento. "Na fila" conta só reforços dentro da validade de 5 min. Nenhum
estado vem de temporizador local.

O SOS discreto continua neutro: nada abre sozinho, e o modo não aparece para os
outros membros.

O "visto" automático deixa de marcar o botão VI como escolhido e aparece na
lista como "Abriu o alerta". Assim a pessoa sabe que ainda precisa confirmar.

### 9. Privacidade e observabilidade

- Push, realtime e outbox: só IDs e o número da etapa. Nada de coordenadas,
  nome, e-mail ou modo.
- Auditoria: `ALERT_ESCALATION_STARTED`, `ALERT_ESCALATION_STEP_REQUESTED`
  (`step`), `ALERT_ESCALATION_STOPPED` (`reason`, `stepsStopped`).
- Métricas com rótulos fechados:
  - `safecircle_sos_escalation_started_total`;
  - `safecircle_sos_escalation_steps_scheduled_total{step}`;
  - `safecircle_sos_escalation_steps_total{step, outcome}`;
  - `safecircle_sos_escalation_step_delay_seconds` (atraso, revela recuperação
    após reinício);
  - `safecircle_sos_escalation_delivery_total{result}` (`dispatched`, `failed`,
    `superseded`, `disabled`, `closed`, `acknowledged`,
    `already_dispatched`, `already_finalized`, `no_devices`, `expired`, `dead`);
  - falhas e duração pelos rótulos `scheduler="sos_escalation"` das métricas de
    scheduler; retries pela outbox (`event_type="PUSH_ALERT_ESCALATION"`).
- Nenhuma permissão Android nova, nenhuma mudança no foreground service, sem
  `ACCESS_BACKGROUND_LOCATION`, e a localização ao vivo não liga sozinha.

## Limitações aceitas

- **Push aceito pelo provedor não pode ser retirado.** Se o reforço já foi
  entregue ao provedor e logo depois alguém confirma, o alerta é encerrado ou
  um membro é removido, a notificação ainda pode aparecer. A revalidação na
  entrega reduz essa janela, mas não a elimina.
- **Entrega at-least-once** (ADR 0011): o reprocessamento de uma etapa já
  repassada é bloqueado por `dispatched_at`. Se a queda ocorrer entre o
  provedor aceitar e o `dispatched_at` ser gravado, o mesmo reforço ainda pode
  chegar duas vezes. Não há garantia de exatamente uma vez.
- **Anti-rajada na entrega é por alerta:** dois workers podem repassar etapas
  diferentes do mesmo alerta se a etapa mais nova for solicitada entre as duas
  decisões. Cada uma era a mais recente quando foi decidida.
- **Instância única** (como os outros schedulers): com várias instâncias, o
  `SKIP LOCKED` evita duplicatas, mas cada uma faz polling.
- **Precisão:** o reforço sai até um intervalo de varredura depois do prazo
  (padrão 5 s), mais o tempo da outbox.
- **App antigo:** o VI do versionCode 6 não interrompe os reforços (§5).
- **Membro sem aparelho registrado:** conta como destinatário elegível. O
  reforço é solicitado e não sai para ninguém, sem erro.

## Adendo — reconciliação de desfechos (issue #62)

O descarte de um reforço expirado ou `DEAD` era gravado só pelo finalizador do
worker, em melhor esforço: uma falha de banco ali deixava a etapa sem desfecho
e a tela em "na fila de envio". Uma reconciliação periódica
(`EscalationReconciler`, mesmo motor `OverdueScheduler`, padrão 60 s) grava o
descarte quando o **próprio** evento da etapa está `DEAD` ou `PROCESSED` há mais
de 30 s, com `UPDATE` condicional e realtime na mesma transação. Evento ausente
(retenção) não é prova e só aparece em métrica. Roda com a flag desligada, não
envia push nem cria etapas. Sem migration: as consultas usam os índices
existentes (`outbox_events_event_type_idx`, `emergency_alerts_pkey`) e uma
varredura de `alert_escalation_steps` (≈120 ms com 150 mil etapas e 550 mil
eventos; ≈9 ms sem inconsistências). Detalhes e operação: runbook §16.6.

## Fora de escopo

SMS, WhatsApp, chamadas, contato com serviços oficiais, escalonamento para
pessoas fora do grupo, encerramento automático, alerta de bateria ou
conectividade.
