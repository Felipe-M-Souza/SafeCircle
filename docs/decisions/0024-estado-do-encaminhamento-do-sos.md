# ADR 0024 — Estado do encaminhamento do SOS e prontidão do grupo

- Status: proposto
- Data: 2026-12-28
- Issue: #82

## Contexto

Um SOS criado num grupo em que ninguém tem aparelho ativo terminava em sucesso
silencioso. O handler de push encontrava zero destinatários e encerrava o evento
como processado. Quem pedia ajuda via "Alerta ativado" e esperava por um aviso
que nunca saiu. O mesmo acontecia quando todos os tokens eram recusados como
inválidos, ou quando o provedor ficava fora até as tentativas esgotarem.

## Decisão

1. **O SOS nunca depende do push.** Ele é gravado e respondido como antes. O
   estado do encaminhamento é um registro à parte (`alert_notification_statuses`),
   gravado em melhor esforço. O estado inicial é gravado num SAVEPOINT dentro da
   criação do alerta, e a leitura também tolera falhas: um erro ali só remove a
   informação, nunca o SOS.
2. **Cinco estados**, só para o alerta de criação (`PUSH_ALERT_CREATED`):
   - `PENDING`: o envio está na fila, ou teve uma falha transitória e vai ser
     tentado de novo;
   - `NO_ELIGIBLE_RECIPIENTS`: nenhum outro membro tem aparelho ativo, ou todos
     os tokens foram recusados como inválidos;
   - `FORWARDED`: o serviço de push aceitou para ao menos um aparelho. **Não é
     entrega nem leitura** (ADR 0023). É definitivo: nunca regride, nem quando o
     evento esgota depois de um aceite parcial;
   - `FAILED`: as tentativas esgotaram (evento DEAD ou expirado) sem nenhum
     aceite;
   - `UNCONFIRMED`: uma tentativa chegou ao serviço de push e o processo caiu
     antes de registrar o desfecho, e nenhum aceite ficou gravado. O aceite pode
     ter acontecido e se perdido: `push_deliveries` só grava aparelhos que ainda
     existem e sai em cascata com eles, então um aparelho removido durante o
     envio leva a prova junto. Em vez de afirmar "ninguém pôde ser avisado" ou
     "tentativas esgotadas", o estado assume a incerteza. Só `FORWARDED` o
     substitui.

   **Marcador de envio.** Antes de chamar o serviço de push, o worker grava
   `dispatch_started_at` e lê o valor anterior. Ele limpa o marcador quando o
   desfecho da tentativa fica conhecido, inclusive "tentar de novo". Se o
   marcador sobrou de uma tentativa anterior e não há aceite gravado, o
   desfecho é `UNCONFIRMED`. Sem queda, o aceite da própria tentativa decide, e
   um aparelho removido no meio não muda nada. Uma falha ao gravar o marcador
   não impede o envio.

3. **Só quem criou o alerta vê o estado.** Os demais membros recebem `null`.
   Alertas anteriores ao recurso também recebem `null`, que o app trata como "sem
   informação". A mudança de estado chega por realtime só para quem criou, e só
   com o `alertId`: o app relê o estado pelo REST.
4. **Textos neutros.** O app nunca diz "entregue", "recebido" ou "grupo
   avisado". Para `NO_ELIGIBLE_RECIPIENTS`, `FAILED` e `UNCONFIRMED`, oferece
   um atalho para ligar para o 190. O atalho só abre o discador. No SOS
   discreto (ADR 0018) o texto e o atalho são os mesmos, sem cor de emergência.
   O leitor de tela não anuncia a mudança sozinho
   (`accessibilityLiveRegion="none"`): o texto continua acessível ao navegar
   até ele, mas não é falado em voz alta sem a pessoa pedir. No SOS comum, os
   avisos que pedem ligação são anunciados com prioridade (`assertive`), e os
   demais sem interromper (`polite`).
5. **Prontidão do grupo, antes da emergência.** `GroupSummary` ganha
   `notificationReadiness` (`NONE`, `SOME` ou `ALL`). O valor conta **pessoas**
   entre os outros membros com ao menos um aparelho ativo, e exclui quem
   consulta. Com `NONE`, a tela inicial (grupo selecionado) e os detalhes do
   grupo mostram um aviso preventivo. O aviso nunca bloqueia o SOS.
6. **Sem reenvio automático** de alertas antigos quando alguém ativa as
   notificações depois.
7. **Observabilidade.** `sos_notification_status_total{status}` conta as
   mudanças de estado. `push_messages_total{result="no_recipients"}` conta os
   outros avisos sem destinatário. Os logs registram apenas ids e contagens.

## Privacidade (decisão do responsável)

A prontidão é um agregado e nunca diz quem está sem notificações. Num grupo de
**duas pessoas**, porém, `NONE` ou `ALL` revela a situação da outra. O
responsável aprovou esse limite e priorizou a segurança: saber, antes da
emergência, que ninguém será avisado vale mais do que esconder esse dado de uma
pessoa que a própria usuária escolheu como contato de confiança. Nenhum token,
aparelho ou identidade é exposto.

## Consequências

- A migration 0018 é aditiva: um tipo enum e uma tabela (com o marcador
  `dispatch_started_at`) com FK em cascata. Uma
  API anterior ignora a tabela; um app anterior ignora os campos novos.
- O estado vale apenas para o alerta de criação. O reforço (ADR 0019) continua
  com o acompanhamento próprio.
- `FORWARDED` continua sem provar que alguém viu. Só a confirmação de um membro
  prova isso.
