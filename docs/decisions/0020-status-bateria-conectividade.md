# ADR 0020 — Status de bateria e conectividade durante SOS e Trajeto Seguro

Status: proposto — 2026-12-24 (PR "feat: status de bateria e conectividade v1")
Estende: ADR 0004 (alerta), ADR 0006 (realtime), ADR 0007 e 0015 (localização
ao vivo), ADR 0009 (trajeto), ADR 0011 (outbox), ADR 0012 (segurança e
privacidade) e ADR 0018 (SOS discreto)

## Problema

Durante um SOS ou um Trajeto Seguro, quem acompanha pergunta: "o celular dela
ainda tem bateria?" e "quando foi a última notícia?". Hoje a tela não responde.
O grupo vê uma posição parada e não sabe se é porque a pessoa parou, porque o
celular ficou sem bateria ou porque perdeu sinal.

A resposta precisa ser útil sem virar vigilância. Precisa também ser honesta:
falta de comunicação não prova que o aparelho desligou, nem que algo aconteceu.

## Decisão

### 1. O que é compartilhado e quando

- Nível de bateria (0–100, ou "não informado"), faixa (normal, baixa ≤ 20%,
  crítica ≤ 10%) e estado de carregamento (`CHARGING`, `FULL`, `NOT_CHARGING`,
  `UNKNOWN`).
- Horário da **última comunicação recebida pelo servidor** da origem
  autorizada (relógio do servidor).
- Horário da última localização **já registrada** na atividade (reaproveita
  localização ao vivo e o snapshot da ativação; nada novo é coletado). Ele
  acompanha a localização ao vivo mesmo com a bateria desligada (ver §10).

Só durante uma atividade aberta: SOS `ACTIVE` (normal ou discreto) ou trajeto
`ACTIVE`/`OVERDUE`. Não existe monitoramento de membros fora disso, nem painel
na Home ou na lista de membros. Bateria crítica **não** dispara SOS nem push.

### 2. Consentimento

- **Prévio e opcional, desligado por padrão:** tela "Bateria e conexão" na
  Home explica o que é enviado, o que não é, quem vê e quando. Preferência
  local ao aparelho, por usuário (expo-secure-store, mesmo padrão do ADR 0018).
- Ligada, o app ativa sozinho depois que o servidor confirma o SOS ou o
  trajeto. No SOS discreto não há tela, diálogo nem confirmação no gesto.
- Desligada, a pessoa ainda pode ativar numa atividade específica, na tela de
  detalhes (botão explícito com explicação).
- **Revogar:** "PARAR DE COMPARTILHAR BATERIA" na atividade, ou desligar a
  preferência (interrompe todos os compartilhamentos do aparelho).
- **Desligar nunca espera armazenamento nem rede (revisão Codex P1 de
  2026-12-25).** Na mesma volta do toque, antes de qualquer espera:
  1. a decisão "desligado" passa a valer neste processo e invalida inícios
     automáticos e leituras da preferência em curso;
  2. todos os controllers param (timers e ouvintes removidos);
  3. a revogação do aparelho é registrada e gravada no registro durável
     **antes** das chamadas ao servidor (protocolo de §5 inalterado);
  4. em paralelo, a preferência desligada é gravada. Uma falha não impede a
     outra: falha de armazenamento mostra um aviso, mas a coleta continua
     parada e a revogação segue; falha de rede deixa a revogação pendente
     (reenviada ao reconectar).
- **Indicação durável de desligado:** desligar apaga a preferência **e**
  grava uma marca de desligado (chaves independentes); basta uma das duas
  gravações dar certo para o reinício continuar desligado. Ligado só com a
  preferência "1" e sem marca; falha de leitura é desligado. Ligar só vale
  depois de gravado (se falhar pela metade, desfaz o que der). Gravações
  ficam em fila por conta e uma gravação superada por decisão mais nova é
  pulada: nunca sobrescreve a escolha mais recente.
- **Limite honesto:** se o armazenamento seguro inteiro estiver indisponível
  (nenhuma das duas gravações e nem o registro de revogações conseguem
  gravar), o desligado vale só até o app ser encerrado. A tela avisa que a
  escolha não pôde ser salva. Nesse caso o marcador de durabilidade perdida
  do registro (§8) também pode não ser gravado; não há outro armazenamento
  confiável onde prometer persistência.
- O treino do gesto do SOS discreto não cria alerta e, portanto, nunca ativa
  nem envia nada.

### 3. Modelo de dados (migration `0014_activity_device_status`, só adições)

Tabela `activity_device_status`, uma linha por **compartilhamento**:

- `alert_id` **ou** `journey_id` (CHECK `num_nonnulls = 1`, FK `ON DELETE
CASCADE`); `user_id` (dono, cascade); `source_session_id` (sessão de login que
  ativou, FK `SET NULL`);
- `status` (`ACTIVE`/`STOPPED`) e `stop_reason` (`STOPPED_BY_USER`,
  `ACTIVITY_ENDED`, `REPLACED`, `SIGNED_OUT`, `ACCESS_LOST`, `DISABLED`);
- última amostra: `battery_level` (CHECK 0–100), `charging_state`,
  `sample_captured_at`, `last_received_at` (servidor), `last_sequence`;
- índices únicos parciais "um ACTIVE por alerta/trajeto", índices por
  atividade, dono e sessão, e índice parcial para a varredura de retenção.

Não há tabela de histórico: cada amostra aceita **sobrescreve** a anterior.

### 4. Identidade da origem e dois aparelhos

A origem é a **sessão de login** (`sid` do access token, validado a cada
requisição desde a Phase 11). É um identificador técnico que já existe, não
identifica hardware e muda a cada login. O `shareId` devolvido na ativação é
opaco e vinculado à atividade; sozinho, não autoriza nada.

- Outro aparelho da mesma conta recebe `409 DEVICE_STATUS_OTHER_SOURCE` ao
  ativar, e `409 DEVICE_STATUS_NOT_ACTIVE` se tentar enviar com o `shareId` do
  primeiro. As amostras dos dois nunca se misturam.
- Troca de aparelho só com `replaceOtherSource: true`, por toque explícito em
  "USAR ESTE CELULAR". O compartilhamento anterior termina como `REPLACED`, com
  a amostra apagada; um `shareId` novo é emitido.
- Reativar na mesma sessão é idempotente e devolve `lastSequence`: o app
  retoma depois de reiniciar sem colidir com amostras já aceitas. A retomada
  **automática** só acontece com o consentimento prévio ainda ligado, num
  controller que não foi parado neste processo e sem revogação pendente.
  Reativar com revogação pendente revoga o compartilhamento antigo **antes**;
  sem rede, não ativa.
- Desligar "Bateria e conexão" chama `POST /me/device-status/stop`, que revoga
  **todos** os compartilhamentos com esta sessão como origem, inclusive os que
  o app ainda não restaurou na memória (ex.: depois de reiniciar). Sem rede, a
  chamada é repetida no resync e nada é retomado até confirmar. Reenviada
  depois de um novo login, ela leva `sourceSessionId` (a sessão que revogou) e
  `startedBefore` (o instante da revogação, com 2 min de folga para o relógio
  estimado): nunca alcança outra sessão, outra conta ou um compartilhamento
  autorizado depois. Enquanto ela estiver pendente, nenhuma ativação acontece
  nesta sessão.
- Revogação com `shareId` só encerra aquele compartilhamento: uma revogação
  atrasada do aparelho antigo não derruba o novo.

Nada de IMEI, MAC, número de série, SSID, BSSID, operadora ou IP.

### 5. Validação, ordem e frequência

- Corpo **estrito** (zod `strictObject`): campo extra (ex.: `ssid`, `imei`)
  → `400 VALIDATION_ERROR`. Nível inteiro 0–100 ou `null`; enum fechado.
- **Ordem e replay:** `sequence` precisa ser maior que `last_sequence`. Replay
  e fora de ordem são ignorados com `200 {result: "DUPLICATE"}`, sem erro e sem
  sobrescrever.
- **Amostra atrasada:** `capturedAt` (já corrigido pelo relógio do servidor no
  app) com mais de 60 s → `200 {result: "TOO_OLD"}`. O app estima o relógio do
  servidor pelo ponto médio de cada requisição e fica com a de menor RTT, então
  uma resposta lenta não desvia a estimativa; ao receber `TOO_OLD`, refaz a
  estimativa e tenta uma vez de novo, com leitura nova. Uma amostra presa na rede
  não renova a validade. Mais de 2 min no futuro → 400.
- **Frequência:** no máximo uma amostra aceita a cada 10 s por compartilhamento
  (no banco, `429 DEVICE_STATUS_TOO_FREQUENT`) e 20 escritas por minuto por
  autor, somando atividades (em memória, por instância, como o ADR 0012). SOS,
  confirmação e encerramento não passam por esses limites.
- Uma única instrução `UPDATE ... WHERE status='ACTIVE' AND source_session_id =
sid AND last_sequence < seq AND (intervalo ok)` decide a gravação.

### 6. Encerramento, revogação e concorrência

Encerrar o alerta (resolve/cancel), concluir ou cancelar o trajeto, revogar,
sair ou ser removido do grupo e trocar de aparelho marcam `STOPPED` **e apagam a
amostra na mesma instrução**, dentro da transação da transição. Um envio
concorrente espera o lock da linha, reavalia `status = 'ACTIVE'` e não grava
nada. A ativação trava a linha da atividade (`FOR SHARE`), então não nasce
compartilhamento de atividade que acabou de ser encerrada. Testes com envios e
encerramentos simultâneos provam que nenhuma amostra sobrevive ao fim.

O logout e a revogação de sessões encerram os compartilhamentos daquela origem
(`SIGNED_OUT`). No app, o logout para a bateria na hora — antes do aviso ao
servidor e sem esperar a revogação da localização ao vivo —, e o fim do SOS ou
do trajeto confirmado pelo servidor para a coleta local sem esperar o evento
do realtime. Como a sessão é validada a cada requisição, a sessão revogada já
não escreve antes disso.

### 7. Estados e semântica da conectividade

Calculados com o relógio do servidor:

| Estado        | Significa                                                            |
| ------------- | -------------------------------------------------------------------- |
| `UNAVAILABLE` | sem compartilhamento, sem amostra ou amostra além da retenção (24 h) |
| `RECENT`      | última comunicação há até 120 s                                      |
| `STALE`       | sem comunicação há mais de 120 s; a bateria vira "última informada"  |
| `STOPPED`     | o compartilhamento terminou (motivo não é exibido a outros membros)  |

A presença do **visualizador** no WebSocket nunca é usada. O app não diz
"OFFLINE", "desligado", "bateria acabou" nem "em perigo". O texto de STALE
explica que a causa pode ser falta de conexão, economia de energia, app
fechado ou instabilidade do SafeCircle.

### 8. Ciclo no app

- Primeira amostra logo depois da ativação. O SOS nunca espera: a ativação
  começa **depois** da resposta de `POST /alerts`, sem `await`, e qualquer
  falha fica isolada.
- A cada 30 s **com o app em primeiro plano** (timer desligado em segundo
  plano), ao voltar ao app, ao reconectar e quando muda o carregador ou a faixa
  de bateria (no máximo a cada 15 s).
- **Tela bloqueada:** só se a localização ao vivo estiver ligada. O envio usa
  um ouvinte **passivo** do stream que já existe (ADR 0015): não liga o GPS,
  não muda frequência nem precisão e não conta como assinante. Sem localização
  ao vivo, o envio para até o app voltar. Não há serviço em primeiro plano
  próprio, tarefa em segundo plano, wake lock nem
  `ACCESS_BACKGROUND_LOCATION`.
- **Sem fila:** falha de rede descarta a amostra. Na reconexão o app lê a
  bateria de novo e envia só o estado vigente.
- **Ativações concorrentes (revisão Codex de 2026-12-24):** a ativação é
  idempotente na mesma sessão, então a recuperação automática (`DUPLICATE`) e
  uma reativação explícita podem receber o **mesmo** compartilhamento. Uma
  resposta obsoleta nunca revoga sozinha o que a ativação em curso vai adotar:
  o compartilhamento fica "sem dono" até essa ativação terminar, e ela adota um
  e revoga os demais. Se ela falhar ou a pessoa parar, todos são revogados.
  Sem ativação em curso, o compartilhamento obsoleto é revogado na hora.
  Nunca sobra compartilhamento ativo que o app não use, e a recuperação nunca
  cria nem mantém um sozinha.
- **Retomada automática = restaurar, nunca criar (revisão Codex P1):** ao
  reabrir uma atividade, o app só **restaura** um compartilhamento que esta
  sessão já tinha e que o servidor ainda mantém ativo. Usa
  `POST .../device-status/start` com `restoreShareId`: o servidor devolve
  esse mesmo compartilhamento ou responde `409 DEVICE_STATUS_NOT_RESTORABLE`
  **sem criar nada** (revogado, encerrado, trocado ou de outro aparelho). A
  recuperação de sequência (`DUPLICATE`) usa o mesmo modo. Criar um
  compartilhamento novo só por ação explícita (botão ou início do SOS/trajeto
  com o consentimento prévio). Do lado do app, a restauração:
  - só confia numa leitura feita **depois** de o registro de revogações desta
    conta estar pronto e sem mudança desde então (senão pede leitura nova);
  - não acontece se a tela viu qualquer revogação desta atividade ou do
    aparelho: confirmar a revogação (sair do registro) não é consentimento;
  - exige preferência ligada, registro legível, sem marcador de durabilidade
    perdida e a mesma conta, antes e depois de ler a preferência;
  - se falhar por qualquer motivo, fica parada e não vira intenção de ativar
    (reconectar não cria compartilhamento). Uma tentativa por abertura da tela.
- **Início automático = intenção registrada antes de ler a preferência
  (revisão Codex P1 de 2026-12-25):** ao criar o SOS (convencional ou
  discreto) ou o Trajeto Seguro, o app cria o controller da atividade e
  captura a geração dele, a conta e a revisão do consentimento **antes** de
  ler a preferência no armazenamento seguro (que pode demorar). Quando a
  leitura termina, só ativa se nada aconteceu nesse meio-tempo: nenhuma
  parada (manual, revogação, fim da atividade, logout ou "Bateria e conexão"
  desligado — todos incrementam a geração), nenhuma ativação manual, nenhuma
  revogação pendente ou em voo, a mesma conta vinculada ao registro e o
  consentimento não desligado desde o início da leitura. A decisão e a
  ativação acontecem na mesma volta, sem espera entre elas. Se o registro
  carregar depois e revelar uma revogação pendente, o início automático
  desiste (não reconcilia para depois criar). Sem o registro vinculado à conta
  logada, não há início automático. Se a ativação falhar por rede, a intenção
  continua e é repetida ao reconectar só para a mesma conta; qualquer parada
  ou revogação a apaga.
- **Revogação offline (durável):** a coleta para na hora (timers e ouvintes
  removidos antes de qualquer rede). Antes de tentar a rede, a revogação é
  gravada no **registro de revogações pendentes**
  (`apps/mobile/src/device-status/revocation-ledger.ts`), que sobrevive ao app
  encerrado e ao aparelho reiniciado:
  - **o que guarda:** só identificadores — `shareId` (o compartilhamento
    revogado), atividade, sessão de login de origem e instante. Nunca
    bateria, localização, telemetria ou token;
  - **onde:** expo-secure-store, uma chave por conta
    (`safecircle.deviceStatusRevocations.<userId>`). Outra conta no mesmo
    aparelho nunca lê nem reenvia; voltar à conta reenvia as pendências dela;
  - **quando reenvia:** no login/abertura do app, ao voltar ao primeiro plano,
    ao reconectar o realtime e antes de qualquer ativação — por eventos, nunca
    por timer, uma tentativa por gatilho (sem laço);
  - **quando sai (auditoria de 2026-12-24):** só com desfecho autoritativo.
    O reenvio usa `POST /me/device-status/stop` com `shareIds` e
    `ownerUserId`: o servidor responde por compartilhamento `STOPPED`,
    `ALREADY_INACTIVE` (revogado antes, trocado por outro aparelho, atividade
    encerrada, logout, recurso desligado) ou `NOT_FOUND` (não existe para esta
    conta — apagado com a atividade ou a conta), sem depender de acesso ao
    grupo nem do recurso ligado. A parada imediata (online) usa a rota da
    atividade e só o 200 dela remove. **Nenhum erro remove a pendência**: rede,
    5xx, 401, 403, 404 de rota/proxy, 400 e 409 de conta diferente
    (`DEVICE_STATUS_ACCOUNT_MISMATCH`) mantêm a intenção — ausência de acesso
    não é confirmação de revogação. A resposta só é aplicada se a conta do
    registro ainda for a que enviou;
  - **identidade imutável (revisão Codex P2 de 2026-12-25):** a conta e a
    sessão de uma revogação são capturadas quando ela começa — antes de
    qualquer espera do registro, do armazenamento ou da rede — e nunca mudam.
    Desligar "Bateria e conexão" enquanto o registro ainda carrega registra a
    revogação na hora, para a conta e a sessão de quem desligou. Se outra
    conta entrar (ou houver logout) antes de terminar:
    1. a intenção é gravada só no armazenamento da conta original, nunca na
       memória nem no registro da conta nova;
    2. antes de **cada** pedido ao servidor a conta vinculada é conferida; se
       mudou, nada mais sai (o token seria o da outra conta). Um pedido que já
       estava em voo pode terminar, e a resposta só vale para a conta dona;
    3. a conta original reenvia a intenção quando voltar, com a sessão
       original; a conta nova não herda nem envia nada dela, e os
       compartilhamentos dela continuam;
    4. a rodada de reenvio é por conta: a de uma conta que saiu não é
       reaproveitada pela que entrou.
       Limite: se o armazenamento seguro estiver indisponível e a conta mudar
       antes de o servidor confirmar, a intenção da conta original (que só
       existia em memória) se perde; a coleta já parou, e o servidor marca o
       compartilhamento como sem comunicação recente. Nunca é enviada pela
       outra conta;
  - **renovação de token:** um pedido recusado com 401 só é repetido se o
    token renovado for da **mesma conta** do pedido original; uma renovação
    começada antes de logout ou de troca de conta é descartada (não substitui
    o token nem o refresh token da conta atual, e uma falha dela não
    desconecta a conta que entrou depois). O servidor continua sendo a
    autoridade: `ownerUserId` diferente da conta do token é recusado (409) e a
    parada por atividade exige ser dono da atividade;
  - **prioridade:** com revogação pendente da atividade (ou do aparelho), a
    ativação resolve a revogação primeiro e, sem rede, não ativa; a retomada
    automática fica bloqueada; o compartilhamento revogado nunca mais envia;
  - **capacidade (sem descarte):** as intenções são divididas em até 8 blocos
    de ~1,8 KB (o secure-store recomenda valores de até ~2 KB), cerca de 60
    pendências por conta. **Nenhuma é descartada**: o que não couber continua
    em memória e é tratado como falha de durabilidade (abaixo). Nunca se
    "compacta" ampliando o escopo (ex.: virar revogação do aparelho inteiro),
    para não derrubar compartilhamentos que a pessoa ainda quer;
  - **gravações em série (revisão Codex de 2026-12-24):** leitura inicial,
    gravações, marcador e limpeza passam por uma fila única, uma operação por
    vez. Cada gravação tira o retrato da memória quando chega a vez dela, então
    revogações simultâneas nunca se sobrescrevem (uma gravação antiga não
    termina depois de uma nova). Revogação registrada antes de a leitura
    inicial terminar só grava depois dela, sem apagar o que estava salvo; ao
    trocar de conta com gravação pendente, a conta que saiu grava o próprio
    retrato final. A fila nunca atrasa a interrupção: parar ou desligar
    remove timers e ouvintes na hora e só depois espera a gravação, que
    continua acontecendo antes de qualquer chamada de revogação ao servidor;
  - **falha de armazenamento:** leitura que falha deixa o app no lado seguro
    (nada é retomado sozinho no processo) e **nunca é sobrescrita às cegas**:
    antes da próxima gravação o registro tenta ler de novo e soma o que estava
    salvo; se ainda não conseguir ler, não substitui nenhum bloco e grava o
    marcador (abaixo), que sobrevive ao reinício. A conta só fica pronta depois
    da própria leitura, mesmo se trocar no meio da abertura anterior. Escrita que falha (ou falta de
    espaço) mantém a revogação em memória e tentada na hora, e grava um
    **marcador mínimo** (só a sessão de login) que, depois de reiniciar,
    impede qualquer retomada automática daquela sessão. O marcador some em
    outro login (compartilhamentos de uma sessão só são retomáveis por ela) ou
    quando tudo da perda é resolvido no mesmo processo;
  - **impossibilidade técnica documentada:** se nem o marcador puder ser
    gravado (secure-store indisponível) e o app for encerrado antes de a rede
    voltar, a intenção se perde no aparelho. Não há fallback para
    armazenamento inseguro. O que continua valendo: a coleta parou na hora; a
    revogação foi tentada imediatamente; no servidor a amostra fica STALE em
    2 min e é apagada em 24 h; a retomada automática ainda exige a mesma sessão
    e a preferência ligada. A tela do dono avisa quando a interrupção não pôde
    ser guardada;
  - **exclusão de conta:** o registro da conta é apagado.

  Até a reconexão o servidor não sabe da revogação: a amostra que já existia
  continua visível ao grupo até ficar STALE, a atividade terminar ou a
  retenção de 24 h passar. A tela do dono avisa que a confirmação depende da
  volta da conexão.

  **Exposição residual (decisão da auditoria):** a amostra desatualizada
  continua visível depois de 2 min, sempre como "Sem atualização recente" e
  "Última bateria informada: N%" com o horário, nunca como nível atual, e com
  o aviso de que não confirma segurança nem significa falta de internet. A
  política de 24 h **não** foi reduzida: em emergência, "estava com 3% há 40
  min" explica o silêncio e orienta quem ajuda; esconder o valor removeria
  essa utilidade, e a revogação (quando chega) apaga a amostra na hora.
  Retenção no banco = visibilidade: não há amostra guardada que o grupo não
  possa ver enquanto a atividade está aberta, nem visível depois de apagada.

- Para tudo: fim da atividade, revogação, logout, perda de acesso, outra origem,
  recurso desligado ou API sem suporte.

### 9. Dependência

`expo-battery ~57.0.3`, a versão do SDK 57 em `bundledNativeModules.json`.
Manifest Android **vazio**, sem config plugin: nenhuma permissão nova. No
Android lê o broadcast fixo `ACTION_BATTERY_CHANGED`; os receivers só existem
enquanto há ouvinte. Conectividade **não** precisou de biblioteca: a "última
comunicação" é medida no servidor e a reconexão vem dos sinais que o app já
tem (AppState, realtime, respostas da API). O lockfile ganhou só o pacote.

### 10. Realtime, auditoria e métricas

- Evento `ACTIVITY_DEVICE_STATUS_UPDATED` com `alertId` **ou** `journeyId` e
  `groupId`; o app busca o estado no REST. Publicado na ativação, a cada
  amostra aceita, no encerramento e quando a retenção apaga a amostra. Clientes
  antigos ignoram o tipo. Não é evento "de alerta" e não recarrega a Home.
- A tela envelhece sozinha: usa `serverNow` da resposta e o tempo decorrido
  para mostrar "há N segundos" e virar STALE sem nova consulta.
- `ALERT_LIVE_LOCATION_UPDATED` e `JOURNEY_LOCATION_UPDATED` da atividade
  também atualizam o horário da última localização, independente da bateria.
  Como a localização muda bem mais que a bateria e o horário tem precisão de
  minuto, os eventos são agrupados: no máximo uma consulta a cada 15 s, e uma
  consulta feita por outro motivo já cobre a pendente. Seção oculta (sem
  acesso ou recurso indisponível) não consulta.
- Auditoria só em ativação e encerramento (`DEVICE_STATUS_SHARING_STARTED` e
  `_STOPPED`, metadata `resource` e `reason`), nunca por amostra.
- Métricas de rótulos fechados:
  - `safecircle_device_status_updates_total{resource,result}` (`accepted`,
    `duplicate`, `too_old`, `rate_limited`, `rejected`, `failed`);
  - `safecircle_device_status_shares_total{resource,event}` (`started` e os
    motivos de encerramento);
  - `safecircle_device_status_samples_expired_total`.
    Nunca usuário, atividade, percentual ou horário.
- Nenhum push, e-mail ou log com o nível de bateria. Amostra não é
  confirmação humana e não toca no escalonamento (ADR 0019).

### 11. Retenção e direitos do titular

- Encerrar ou revogar apaga a amostra na hora.
- Sem renovação por 24 h, a amostra some da leitura e é apagada pela
  varredura, mesmo com a atividade aberta.
- Registros encerrados (sem amostra; só início, fim e motivo) são apagados 30
  dias depois por `pnpm privacy:cleanup` e somem junto com a atividade.
- Exclusão de conta: cascade pelo dono; atividades ativas já bloqueiam a
  exclusão (Phase 12).
- Exportação: `deviceStatusShares` com os compartilhamentos do titular e a
  última amostra, quando existe.

### 12. Ativação controlada

`ACTIVITY_DEVICE_STATUS_ENABLED=false` por padrão. Desligado:

- ativar, enviar e ler respondem `404 DEVICE_STATUS_UNAVAILABLE`; revogar
  continua funcionando;
- a varredura (na subida e a cada minuto) encerra os compartilhamentos ativos
  como `DISABLED`;
- religar **não** restaura consentimento, compartilhamento nem amostra.

O app trata 404 (recurso desligado ou rota inexistente da API antiga) como "sem
suporte": esconde a seção e não tenta de novo por 10 min. O app 0.1.0 (6)
não conhece o recurso e continua igual: nenhum campo novo nas respostas
antigas, tipo de evento novo ignorado.

## Parâmetros

Centralizados em `apps/api/src/modules/device-status/device-status.config.ts`
e validados quando o módulo carrega (crítico < baixo, intervalo mínimo <
intervalo, desatualizado ≥ 3× intervalo, retenção > desatualizado). O app
recebe os intervalos na ativação e os limita a faixas seguras.

| Parâmetro                         | Valor         |
| --------------------------------- | ------------- |
| Bateria baixa / crítica           | ≤ 20% / ≤ 10% |
| Intervalo normal de envio         | 30 s          |
| Intervalo mínimo aceito           | 10 s          |
| Antecipação por mudança relevante | ≥ 15 s        |
| Desatualizado após                | 120 s         |
| Idade máxima da amostra           | 60 s          |
| Retenção da última amostra        | 24 h          |
| Escritas por autor                | 20/min        |
| Retenção de registro encerrado    | 30 dias       |

## Alternativas consideradas

- **Bateria dentro do ponto de localização ao vivo:** rejeitada. Obrigaria a
  ligar o GPS para saber a bateria e misturaria consentimentos diferentes.
- **Colunas na tabela do alerta e do trajeto:** rejeitada. Duplicaria lógica e
  não comporta troca de origem nem o registro de revogação.
- **Histórico de amostras:** rejeitado. Viraria monitoramento contínuo e não
  ajuda quem está acompanhando.
- **Presença no WebSocket como conectividade:** rejeitada. Mostra a conexão de
  quem olha, não a de quem compartilha.
- **`@react-native-community/netinfo`/`expo-network`:** desnecessários. A
  conectividade que importa é a comunicação recebida pelo servidor; tipo de
  rede e SSID seriam coleta sem finalidade.
- **Tarefa em segundo plano ou serviço próprio:** rejeitados. Mais permissão,
  mais consumo e revisão da Play, em troca de pouco quando a localização ao
  vivo já cobre a tela bloqueada.
- **Identificador de instalação novo:** rejeitado. A sessão de login já é um
  identificador técnico autorizado e validado a cada requisição.
- **Pedir confirmação no SOS discreto:** rejeitado pelo ADR 0018; o
  consentimento é prévio.

## Invariantes de consentimento, revogação e recuperação

O fluxo no app é uma máquina de estados por atividade (`IDLE` → `STARTING` →
`ACTIVE` → `STOPPED`, mais `UNSUPPORTED` e `OTHER_SOURCE`) com uma
**geração** que toda parada e toda ativação incrementam. Garantias (cada uma
com teste determinístico, promessas controladas):

1. **Revogação prevalece sobre autorização obsoleta.** A revogação é gravada
   antes da rede; restauração com revogação pendente ou em voo desiste em vez
   de reconciliar; leitura anterior à revogação não autoriza nada; e o
   servidor recusa restaurar compartilhamento que não está mais ativo.
2. **Operações antigas não alteram gerações novas.** Respostas de ativação,
   recuperação e envio revalidam geração, estado, compartilhamento e conta
   **depois** de cada espera. Compartilhamento devolvido por resposta
   obsoleta fica "sem dono" até a ativação em curso decidir (adota um, revoga
   o resto); sem ativação em curso, é revogado. A recuperação decide e para
   na mesma volta, sem espera entre a checagem e a parada.
3. **Retomada automática não é consentimento novo.** Só restaura; nunca cria.
   Criar exige ação explícita da pessoa ou o início de uma atividade nova com
   o consentimento prévio ligado — e esse início automático é uma intenção
   registrada antes de ler a preferência, invalidada por qualquer parada,
   revogação, ativação manual, troca de conta, fim da atividade ou
   consentimento desligado durante a leitura. Leitura atrasada nunca cria.
4. **Falha de armazenamento não permite retomada indevida.** Registro não
   carregado, ilegível ou com marcador de durabilidade perdida bloqueia a
   retomada; leitura parcial nunca é sobrescrita (ver §8).
5. **Troca de conta invalida operações da conta anterior.** A resposta de uma
   ativação iniciada por outra conta é abandonada sem adotar nem registrar
   revogação em nome da conta nova; a retomada exige o registro da mesma
   conta, assim como o início automático e a repetição de uma ativação
   depois de reconectar; o reenvio leva `ownerUserId` (409 se diferente). Os
   compartilhamentos da sessão anterior são encerrados pelo logout
   (`SIGNED_OUT`). A identidade de uma operação (conta e sessão) é capturada
   quando ela começa e nunca muda: uma troca de conta não redireciona
   revogação, reenvio, pedido repetido nem renovação de token da conta
   anterior para a nova.
6. **Nenhuma coleta fora de atividade autorizada.** O servidor aceita amostra
   só de compartilhamento `ACTIVE`, da sessão de origem, com a atividade
   aberta; o app para em qualquer recusa e a retomada exige atividade aberta.
7. **Interromper nunca espera armazenamento nem rede.** Desligar a
   preferência, parar na atividade, logout e fim da atividade param a coleta
   na mesma volta; a revogação é gravada antes do servidor e a preferência
   desligada é gravada em paralelo, com indicação durável que prevalece sobre
   a preferência antiga. Uma requisição que já estava em andamento pode
   terminar, mas nenhum envio novo começa depois da parada.

### Pontos de entrada auditados

| Ponto                                              | Cria? | Proteção contra operação obsoleta                                                                                                                                                               |
| -------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SOS convencional / discreto, Trajeto (automático)  | Sim   | `startAutomatically`: geração, conta, revogação e consentimento capturados antes da leitura; rechecados depois dela                                                                             |
| Botão "Compartilhar" (ativação manual)             | Sim   | `start`: geração e conta revalidadas depois de cada espera; revogação pendente reconciliada antes                                                                                               |
| "Usar este aparelho" (`replaceOtherSource`)        | Sim   | Igual à ativação manual, só por toque explícito                                                                                                                                                 |
| Retomada ao abrir a tela                           | Não   | `restore` (`restoreShareId`): servidor recusa sem criar; leitura posterior ao registro; revogação vista bloqueia                                                                                |
| Recuperação de sequência (`DUPLICATE`)             | Não   | Só restaura o próprio; geração, estado, compartilhamento e conta revalidados; decide e para sem espera                                                                                          |
| Reconexão / volta ao app (`resync`)                | Não\* | Só repete intenção ainda viva (`wanted`) e da mesma conta; toda parada a apaga                                                                                                                  |
| Parada manual, fim da atividade, logout            | —     | Param antes de qualquer espera (o fim da atividade logo após a confirmação do servidor, sem esperar o realtime; o logout antes da rede); geração incrementada; revogação gravada antes da rede  |
| Exclusão de conta                                  | —     | Mesma parada do logout depois da exclusão confirmada; o registro da conta excluída é apagado em seguida                                                                                         |
| Revogação offline / ativar e desligar em sequência | —     | Parada local imediata; revogação no registro durável; gerações e fila da preferência descartam o obsoleto                                                                                       |
| "Bateria e conexão" desligado                      | —     | Decisão e revisão do consentimento mudam na hora; para tudo antes de gravar; revogação gravada antes da rede; preferência gravada em paralelo, com falha tratada à parte                        |
| Limpeza de órfãos                                  | —     | Só em nome da conta que recebeu a resposta; nunca revoga o que a ativação atual adotou                                                                                                          |
| Troca de conta                                     | —     | Respostas da conta anterior abandonadas; registro, início automático e reconexão exigem a mesma conta; revogações gravadas só para a conta original e nunca enviadas com o token de outra conta |
| Renovação de token / pedido repetido depois de 401 | —     | Só repete com token renovado da mesma conta; renovação começada antes de logout ou troca de conta é descartada                                                                                  |

\* Repete a ativação que a pessoa (ou o início automático) já autorizou e que
falhou por rede; nunca começa uma intenção nova.

## Consequências e limitações

- Com o app fechado ou em segundo plano **sem** localização ao vivo, o grupo
  verá "Sem atualização recente" depois de 2 min. É a restrição honesta do
  Android sem serviço próprio, documentada na tela de configuração.
- Bloqueado com localização ao vivo, o envio segue o ritmo do GPS (no mínimo
  30 s entre amostras). Parado no mesmo lugar, o Android pode espaçar as
  amostras e o status pode ficar STALE.
- O limite por autor é por instância (ADR 0012).
- Consumo: no máximo 2 requisições por minuto por atividade (~0,4 KB cada) e
  uma leitura de bateria sem GPS. Validação real em aparelho pendente
  (DEVICE-STATUS-ANDROID-08).
- Roteiros físicos `DEVICE-STATUS-ANDROID-01..08` pendentes, no
  `manual-device-test-plan.md`.
