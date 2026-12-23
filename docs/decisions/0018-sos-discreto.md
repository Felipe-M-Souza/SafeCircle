# ADR 0018 — SOS discreto como modo de acionamento

Status: proposto — 2026-12-23 (PR "feat: adiciona SOS discreto")
Estende: ADR 0004 (alerta de emergência), ADR 0005 (push), ADR 0006 (realtime),
ADR 0011 (outbox) e ADR 0015 (localização com a tela bloqueada)

## Problema

Em algumas situações, quem precisa de ajuda está perto de alguém que pode ver a
tela do aparelho. O SOS atual é deliberadamente visível: botão vermelho grande,
"Ativando alerta..." e, depois do envio, a tela de detalhes com "🚨 Alerta
ativo". Isso é bom para quem está sozinho e ruim para quem está sendo observado.

A pessoa precisa de uma forma de pedir o **mesmo** socorro com **menos exposição
visual no próprio aparelho**, sem que o grupo de confiança deixe de saber.

## Decisão

### 1. Mesmo alerta, outro modo de acionamento

SOS discreto **não** é um recurso paralelo. É uma coluna nova em
`emergency_alerts`:

- `activation_mode` — enum PostgreSQL `alert_activation_mode` com
  `STANDARD | DISCREET`, `NOT NULL DEFAULT 'STANDARD'`;
- migration `0012_discreet_sos` só adiciona o tipo e a coluna. Registros
  anteriores passam a valer `STANDARD` pelo default, sem backfill nem reescrita
  de migration aplicada.

Tudo o mais é reaproveitado sem mudança: membership, anti-IDOR, um ACTIVE por
(usuário, grupo), idempotência, localização inicial, localização ao vivo,
acknowledge, resolve/cancel, outbox, push, realtime e auditoria.

### 2. "Discreto" não é "invisível"

| Discreto (o que fazemos)                                          | Invisível (o que NÃO fazemos)                   |
| ----------------------------------------------------------------- | ----------------------------------------------- |
| Menos elementos visuais no aparelho de quem pede ajuda            | Esconder a emergência das pessoas de confiança  |
| Mesmo push, mesmo realtime, mesma severidade para o grupo         | Push silencioso, prioridade menor, ou sem push  |
| Mesma autorização, auditoria e persistência                       | Exceções de autenticação, auditoria ou retenção |
| Notificação fixa do Android quando a localização ao vivo é ligada | Ocultar a notificação do foreground service     |

Os textos nunca dizem "invisível" nem "silencioso". Usamos "SOS discreto" e
"pedido de ajuda com menos elementos visuais na tela".

### 3. API compatível

`POST /alerts` aceita `activationMode` opcional:

- ausente → `STANDARD` (clientes antigos funcionam sem mudança);
- `"STANDARD"` ou `"DISCREET"` → aceitos;
- qualquer outro valor (inclusive minúsculo, `null`, número) → `400 VALIDATION_ERROR`.

A resposta inclui `activationMode` **só para o criador**; para os demais membros
o campo vem `null`. O grupo vê uma emergência comum: o modo não acrescenta nada a
quem vai ajudar e poderia ser lido como "menos grave". O criador precisa do
campo para a própria tela ("Acionado em modo discreto"). A exportação de dados
(`/me/privacy/export`) inclui o modo dos alertas da própria pessoa.

### 4. Idempotência

O hash da intenção passa a considerar o modo **sem quebrar chaves antigas**:

- `STANDARD` → hash de `{ groupId, location }`, exatamente o payload anterior
  ao SOS discreto. Chave gravada por um cliente antigo continua casando no
  replay, e omitir o campo é a mesma intenção que enviar `STANDARD`;
- `DISCREET` → hash de `{ groupId, location, activationMode }`.

Mesma chave + mesmo modo → replay (`Idempotent-Replayed: true`, sem novos
efeitos). Mesma chave + modo diferente → `409 IDEMPOTENCY_KEY_REUSED`.

No app, a chave da tentativa que falhou por rede só é reaproveitada se for do
mesmo grupo **e** do mesmo modo.

### 5. Um ACTIVE por (usuário, grupo), qualquer que seja o modo

O índice único parcial `emergency_alerts_active_per_user_group_unique` não muda
e não ganha uma versão por modo. Um SOS discreto com SOS normal ativo (ou o
contrário) recebe `409 ALERT_ALREADY_ACTIVE`. Gestos simultâneos com chaves
diferentes resultam em exatamente um alerta, garantido pelo banco.

### 6. Push, realtime, auditoria e métricas

- **Push**: idêntico ao SOS normal ("Alerta de emergência", mesmo corpo, mesmo
  canal, mesmo `data`). Nada de "SOS DISCRETO" na tela bloqueada de ninguém;
  continua sem nome, coordenadas ou e-mail.
- **Realtime**: payload inalterado (`alertId`, `groupId`). Não há benefício
  funcional em ampliar o evento, e quem precisa do modo (o criador) busca pelo
  REST.
- **Auditoria**: `ALERT_CREATED` ganha `metadata.activationMode`
  (`STANDARD | DISCREET`), chave adicionada à allow-list. Sem coordenadas,
  nome ou payload bruto.
- **Métrica**: `safecircle_emergency_alert_created_total{activation_mode}` com
  rótulos fechados `standard | discreet`. Replays não contam. A métrica antiga
  `safecircle_alert_transitions_total{transition="created"}` continua.

### 7. Acionamento no app (v1)

- **Consentimento**: o recurso começa desligado. Só aparece na Home depois que a
  pessoa abre "SOS discreto", lê o que acontece e toca em ATIVAR. A preferência
  é local ao aparelho, por usuário (chave com o id no expo-secure-store), para
  que um aparelho compartilhado não herde a escolha de outra conta. Não vai ao
  servidor: o modo já viaja em cada pedido.
- **Gesto**: uma área de aparência neutra ("Acesso rápido") abaixo do botão SOS.
  Pressionar e segurar por ~2 s, o mesmo gesto do SOS normal, reaproveitado no
  hook `useHoldGesture`. Soltar antes cancela.
- **Contra acionamento acidental**: depois do gesto, ~3 s de "Enviando..." com
  "Cancelar", em texto pequeno. Sem pergunta chamativa e sem PIN. Se não
  cancelar, o pedido é enviado.
- **Feedback**: "Solicitação enviada." só depois da resposta do servidor. A
  Home troca a área por um cartão neutro ("Solicitação em andamento." + "Ver
  detalhes"), sem a cor de emergência. Nenhuma navegação automática para a tela
  de alerta.
- **Falha**: "Não foi possível enviar. Verifique a conexão e tente novamente."
  com "Tentar novamente", que reaproveita a chave. Nunca sucesso falso.
- **Teste do gesto**: na configuração, "TESTAR ACIONAMENTO" usa o mesmo gesto e a
  mesma contagem, mas o componente em modo `practice` não recebe função de envio:
  não há como criar alerta, enviar push ou publicar realtime.
- **Detalhes e lista**: o criador vê "Acionado em modo discreto" nos detalhes e
  "Modo discreto" na lista. Ações (localização ao vivo, ESTOU EM SEGURANÇA,
  CANCELAR ALERTA) iguais. Outros membros não veem diferença; VI O ALERTA e
  ESTOU INDO AJUDAR continuam iguais.
- **Acessibilidade**: rótulo "SOS discreto" e dica de "dois segundos" para
  leitores de tela, estado ocupado, região viva para "Enviando..." e falha como
  `alert`. O SOS tradicional continua disponível. O discreto nunca é a única
  forma de pedir ajuda.

### 8. Localização e foreground service

ADR 0015 continua integral:

- a localização inicial é o mesmo snapshot pontual, em primeiro plano, que nunca
  bloqueia o pedido;
- `ACCESS_BACKGROUND_LOCATION` **não** é adicionado;
- o SOS discreto **não** liga a localização ao vivo. Ela continua exigindo uma
  ação explícita na tela do alerta, com o foreground service e a notificação
  fixa do Android;
- não tentamos esconder a notificação fixa. Segurança física não justifica
  burlar requisitos da plataforma, e esconder o sinal de coleta de localização
  abriria espaço para uso como ferramenta de vigilância.

## Por que não botões físicos ou ganchos em segundo plano na v1

Botão de volume, botão liga/desliga, Accessibility Service, BroadcastReceiver de
hardware, widget, atalho na tela bloqueada, chacoalhar e tecla em segundo plano
ficaram de fora:

- exigem permissões sensíveis (Accessibility, sobreposição) ou execução em
  segundo plano, com revisão específica da Play e risco de reprovação;
- têm taxa alta de disparo acidental (bolso, bolsa) e são difíceis de testar de
  forma determinística;
- precisam de tratamento de bateria e fabricante (Doze, OEMs) que não cabe numa
  v1.

Ficam para fases futuras, cada uma com ADR própria.

## Alternativas consideradas

- **Tabela ou endpoint separado para SOS discreto**: rejeitada. Duplicaria
  regras de segurança, idempotência e efeitos, e abriria espaço para divergência.
- **Booleano `is_discreet`**: rejeitado. O enum é mais legível, valida no banco e
  comporta novos modos de acionamento futuros sem migration de tipo.
- **Coluna nullable sem default**: rejeitada. O default `STANDARD` descreve
  corretamente os registros antigos e evita `null` no domínio.
- **Modo no texto do push ou no realtime**: rejeitado. Expõe mais na tela
  bloqueada e não ajuda quem recebe.
- **Modo visível a todos os membros**: rejeitado na v1. Minimização: só quem
  acionou precisa saber.
- **Confirmação com PIN ou diálogo**: rejeitada. Lenta e chamativa. A contagem
  curta cancelável equilibra rapidez e acidente.
- **Sincronizar a preferência no servidor**: rejeitada. Sem necessidade
  legítima: o servidor não precisa saber quem configurou o recurso, só como cada
  alerta foi acionado.
- **Rate limit específico no `POST /alerts`**: mantida a decisão do ADR 0004.
  Limitar pedido de ajuda é perigoso, e o índice de um ACTIVE por
  (usuário, grupo) já contém spam.

## Consequências

Positivas:

- Nenhum backend paralelo. As garantias existentes valem para os dois modos,
  provadas por testes de integração e pelo cenário `DISCREET-SOS-E2E-01`.
- Clientes antigos continuam funcionando sem mudança. Chaves de idempotência
  gravadas antes do deploy continuam válidas.
- O grupo recebe a emergência com a mesma severidade.

Negativas / riscos aceitos:

- A Home ainda mostra o botão SOS vermelho. O "discreto" reduz o que acontece
  **depois** do gesto, não esconde o app. Quem observa a tela de perto pode
  notar o toque prolongado.
- Se a permissão de localização ainda não foi decidida, o Android mostra o
  diálogo do sistema no primeiro acionamento. Isso é inevitável sem pedir a
  permissão antes; recomendamos testar o gesto real uma vez em local seguro.
- O primeiro pedido mostra "Enviando..." por ~3 s. É o custo da proteção contra
  acionamento acidental.
- Num aparelho compartilhado, quem souber onde fica a área pode acioná-la. O
  efeito é um alerta normal em nome da conta logada, como o SOS normal.
