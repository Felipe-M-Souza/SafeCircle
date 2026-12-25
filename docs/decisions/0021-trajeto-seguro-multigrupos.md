# ADR 0021 — Trajeto Seguro Multigrupos v1

## Status

Proposto — branch `feat/multi-group-safe-journey-v1`. Recurso atrás de
`MULTI_GROUP_JOURNEYS_ENABLED=false` (padrão). Estende o ADR 0009 (Trajeto
Seguro), o ADR 0017 (Locais Seguros) e o ADR 0020 (Bateria e Conectividade).

## Contexto

Num teste real, o dono do produto não conseguiu compartilhar o mesmo
deslocamento com dois grupos de confiança (por exemplo, "Família" e
"Trabalho"). O ADR 0009 associa cada trajeto a **um** grupo
(`safe_journeys.group_id`) e garante **um trajeto não finalizado por usuário**
(índice único parcial). Criar um trajeto por grupo violaria essa regra e
duplicaria prazo, vencimento, localização e status do aparelho.

## Decisão

### Um trajeto, vários grupos

Continua existindo **um único trajeto**, com um destino, um prazo, uma sessão
de localização ao vivo, um status de bateria e conectividade, um vencimento
pelo scheduler e as mesmas transições de estado. Muda apenas **quem pode vê-lo**.

Uma nova tabela associativa, `safe_journey_groups`:

| Coluna       | Tipo        | Regra                                               |
| ------------ | ----------- | --------------------------------------------------- |
| `journey_id` | uuid        | FK `safe_journeys` **ON DELETE CASCADE**            |
| `group_id`   | uuid        | FK `trusted_groups` **ON DELETE CASCADE**           |
| `created_at` | timestamptz | Ordem do compartilhamento (a do pedido, na criação) |

- Chave primária `(journey_id, group_id)`: o mesmo grupo nunca aparece duas vezes.
- Índice `safe_journey_groups_group_id_idx`: lista do grupo, saída de membro e
  exclusão do grupo.
- **O índice único "um trajeto não finalizado por usuário" continua.** A
  regra de unicidade não muda; só a visibilidade.

`safe_journeys.group_id` continua existindo (NOT NULL, FK com cascade) como
**grupo principal**, sem nunca decidir acesso. Ele:

- é o primeiro grupo do pedido;
- aponta sempre para um grupo ainda associado enquanto houver algum (o servidor
  o reaponta ao tirar um grupo, e um gatilho o reaponta antes de apagar um grupo);
- é o `groupId` devolvido ao **dono** (compatibilidade com o app 0.1.0/6).

`safe_journeys.cancel_reason` (nova, nula) registra **por que** foi cancelado:
`OWNER` (a pessoa cancelou) ou `NO_GROUPS` (ficou sem nenhum grupo). Há um
CHECK: só pode existir com `status = 'CANCELLED'`.

### Migration 0015 (só adições)

`0015_multi_group_journeys`:

1. cria `safe_journey_groups`, FKs e índice;
2. adiciona `cancel_reason` e o CHECK;
3. **backfill**: o trajeto passa a ser compartilhado com o grupo em que foi
   criado **só se a participação do dono nesse grupo ainda existe**
   (endurecimento de privacidade, abaixo). Os finalizados mantêm a associação de
   criação, como dado histórico. Nenhum outro grupo é acrescentado, e a
   reexecução não duplica nada (`ON CONFLICT DO NOTHING`);
4. **limpeza**: trajeto em andamento (ACTIVE ou OVERDUE) que ficou sem nenhum
   grupo autorizado é cancelado com `NO_GROUPS`. A sessão de localização é
   encerrada e o status do aparelho também, com a amostra apagada. Uma linha de
   auditoria `JOURNEY_CANCELLED` é gravada (`reason: no_groups`,
   `source: migration`, sem ator). Nenhuma linha é apagada: os pontos de
   localização ficam até a retenção de sempre;
5. cria a função `safe_journeys_repoint_primary_group()` e o gatilho
   `trusted_groups_repoint_journeys_before_delete` (BEFORE DELETE, por linha),
   descritos abaixo.

Nenhuma migration anterior foi alterada. A 0015 foi ajustada antes do merge:
ela nunca foi aplicada em ambiente persistente. Todas as instruções rodam na
transação única do migrator.

### Endurecimento de privacidade: participação encerrada não volta a dar acesso

**Problema.** A API anterior apagava a participação ao sair ou remover alguém,
mas deixava o trajeto em andamento como estava. Na primeira versão da 0015, o
backfill copiava `group_id` sem olhar a participação. Com isso, o grupo de que
a dona já tinha saído voltava a ter, pela associação, acesso a:

- trajeto, localização ao vivo e histórico;
- bateria;
- push de atraso e realtime.

Reproduzido em `tests/migration-0015-journey-groups.test.ts`, contra o HEAD
`1856ad5`: o grupo lia o trajeto (200) e recebia 2 pushes de atraso
pendentes.

**Regra.** Uma associação só vale enquanto o **dono do trajeto continua membro
daquele grupo**. O predicado `journeyOwnerInGroup` é aplicado em todo ponto que
usa a associação:

- acesso (`GET`, localização ao vivo e histórico, status do aparelho);
- grupos visíveis;
- lista do grupo;
- destinatários de realtime e push, calculados na entrega (inclusive eventos
  pendentes e retries);
- contagem de grupos restantes, na remoção individual e na perda de
  participação.

O status do aparelho já exigia que quem compartilha fosse membro de um grupo do
trajeto.

A regra vale também para trajetos **finalizados**: quem saiu de um grupo deixa
de ser visto por ele, inclusive no histórico e na última localização dentro da
retenção. Os dados não são apagados por isso; a dona continua vendo tudo.

Como a associação histórica fica, a saída (ou remoção) da dona dispara, só em
realtime e sem auditoria, `JOURNEY_GROUP_REMOVED` para os finalizados mais
recentes dela naquele grupo: os 50 que a lista do grupo mostra. O detalhe e a
lista abertos recarregam e passam a receber 404 (revisão Codex P2).

**Defesa em camadas:**

1. **Na migration:** o backfill e a limpeza descritos acima.
2. **Na leitura e na entrega:** o predicado acima.
3. **Na reconciliação do scheduler**, a cada ciclo, antes do vencimento
   (`reconcileJourneyGroups`). A 0015 roda antes de a API nova subir, e a API
   anterior continua no ar durante o deploy sem conhecer `safe_journey_groups`.
   Nessa janela ela pode:
   - **processar uma saída ou remoção sem desfazer a associação.** A
     reconciliação a desfaz como numa saída normal e cancela com `NO_GROUPS`
     se não sobrar grupo. O cancelamento leva auditoria, realtime para a dona e
     o encerramento de GPS e bateria;
   - **criar um trajeto sem associação.** Ele recebe o grupo de criação, se o
     dono ainda for membro, e nunca outro grupo. Caso contrário, é cancelado.
     Vale também se ele já tiver sido finalizado antes da reconciliação
     (revisão Codex P2): com o dono ainda membro, recebe o grupo de criação e
     o grupo não perde o histórico; sem isso, fica como está. Um cancelado
     por `NO_GROUPS` nunca é reassociado. Só finalizados com prazo nos últimos
     7 dias são procurados: a janela é a do deploy. Só entram na consulta os
     que têm conserto, com o dono ainda no grupo de criação. Os demais nunca
     mudam e não ocupam o lote de quem precisa de reparo (revisão Codex P2).

   Um trajeto sem grupo autorizado é cancelado antes de poder vencer, e
   ninguém é avisado de atraso. Os em andamento são reparados primeiro, e o
   vencimento espera o trajeto ter um grupo válido: na janela do deploy, o
   aviso de atraso nunca é entregue a ninguém e perdido (revisão Codex P2).
   Enquanto isso, a varredura do status do aparelho trata um trajeto ainda
   sem nenhuma associação pelo grupo de criação: não encerra de vez a
   bateria de quem continua no grupo (revisão Codex P2). Os logs trazem só
   contagens.

### Exclusão de um grupo

O FK `safe_journeys.group_id → trusted_groups` tem cascade desde o ADR 0009.
Sem cuidado, apagar o grupo principal destruiria um trajeto ainda
compartilhado com outros grupos. Por isso:

- **gatilho** (vale para qualquer caminho, inclusive SQL manual): antes de o
  grupo sumir, os trajetos que apontam para ele **e ainda têm outro grupo** são
  reapontados para o mais antigo desses outros. Só cai, como antes, o trajeto
  cujo **único** grupo era o apagado;
- a exclusão de conta, único caminho do app que apaga grupos (os que só tinham a
  própria pessoa), agora apaga **um grupo por comando**. Num só comando, dois
  grupos apagados poderiam reapontar um para o outro e levar junto um trajeto
  que ainda tem um terceiro grupo.

### Criação

`POST /journeys` aceita:

- `groupIds: uuid[]` (1 a 10); ou
- o legado `groupId: uuid` (apps até 0.1.0/6).

Exatamente um dos dois deve estar presente; os dois juntos, vazio ou mais de 10
resultam em 400. Regras:

- **Normalização:** repetições (inclusive maiúsculas e minúsculas do mesmo uuid)
  valem uma vez, mantendo a ordem do pedido. O primeiro grupo é o principal.
- **Autorização atômica:** a pessoa precisa ser membro atual de **todos** os
  grupos. Basta um grupo inexistente, de outra pessoa ou de que ela saiu para o
  pedido inteiro ser recusado com o mesmo `404 GROUP_NOT_FOUND`, sem dizer qual
  e sem criar nada (nem trajeto, nem chave de idempotência, nem evento). A
  verificação é repetida **dentro da transação**, com `FOR SHARE` nas
  participações: uma saída concorrente espera o commit e, em seguida,
  desassocia o trajeto (ver "Perda de participação").
- **Idempotência:** a mesma infraestrutura (`journeys.create`). A intenção de
  um grupo tem o **mesmo formato do legado** (`groupId`), então `groupId: X` e
  `groupIds: [X]` com a mesma chave são o mesmo pedido. Vários grupos entram no
  hash **ordenados**: a ordem não muda a intenção. Um conjunto diferente com a
  mesma chave resulta em `409 IDEMPOTENCY_KEY_REUSED`. O replay não republica
  nada.
- **Concorrência:** o índice único continua decidindo. Criações simultâneas
  produzem um trajeto e `409 JOURNEY_ALREADY_ACTIVE` para as demais.
- **Flag:** com `MULTI_GROUP_JOURNEYS_ENABLED=false`, mais de um grupo distinto
  resulta em `409 MULTI_GROUP_JOURNEY_UNAVAILABLE`, sem criar nada. Um grupo
  (em qualquer formato) funciona como sempre. O replay de um pedido já
  atendido continua funcionando mesmo depois de a flag ser desligada.

`GET /journeys/capabilities` → `{ multiGroup, maxGroups }` (`maxGroups` = 10
ligado, 1 desligado). O app só oferece a escolha de vários grupos quando a API
anuncia o recurso. API antiga (404) ou erro: um grupo.

### Representação conforme quem pede

`JourneyView` ganha:

- `groups: [{ id, name }]`: os grupos do trajeto **que quem pede pode ver**.
  O dono vê todos; os demais, só os grupos de que são membros agora. Nunca o
  nome, o id ou a existência de outro grupo;
- `cancellationReason`: `OWNER`, `NO_GROUPS` ou `null`.

`groupId`/`groupName` continuam, com o formato de sempre:

- **dono:** o grupo principal;
- **demais:** o primeiro grupo do trajeto de que a pessoa é membro;
- **`GET /groups/:groupId/journeys`:** o próprio grupo da lista.

O app 0.1.0 (6) ignora os campos novos e continua lendo `groupId`/`groupName`.

### Acesso

Quem vê um trajeto (`GET`, localização ao vivo e histórico, status do aparelho,
lista do grupo): o dono e os membros **atuais** de pelo menos um grupo
**atualmente** associado. Os demais recebem `404 JOURNEY_NOT_FOUND`, a mesma
resposta de um id inexistente (anti-IDOR):

- externo;
- ex-membro;
- membro de um grupo tirado do trajeto;
- membro de um grupo do qual o **dono** do trajeto já não faz parte
  (endurecimento de privacidade, acima).

A checagem acontece em toda requisição. Só o dono confirma a chegada, cancela
ou tira grupos (membro → 403). **Nenhum grupo, nem o dono ou admin do grupo,
interrompe o trajeto para os outros.**

### Parar de compartilhar com um grupo

`DELETE /journeys/:journeyId/groups/:groupId` (só o dono, trajeto ACTIVE ou
OVERDUE):

- trava o trajeto (`FOR UPDATE`): duas remoções concorrentes nunca tiram os dois
  últimos grupos (uma recebe 409);
- apaga a associação e reaponta o principal, se era ele. O trajeto, a sessão de
  localização e o status do aparelho **seguem**, e os outros grupos não percebem
  nada;
- quem via só por aquele grupo perde o acesso **na hora**;
- grupo que não está no trajeto: nada muda (200, idempotente);
- trajeto finalizado: `409 JOURNEY_NOT_ACTIVE`; grupo malformado: 404;
- vale com a flag desligada, porque reduzir o compartilhamento é sempre permitido;
- grupos **nunca** são adicionados depois da criação: não há endpoint para isso
  e nada no servidor adiciona grupos sozinho.

### Último grupo

- **Remoção explícita do último grupo:** `409 JOURNEY_LAST_GROUP`. Para parar
  de compartilhar com todos, a pessoa cancela o trajeto, com a confirmação de
  sempre. Assim, uma ação "tirar grupo" nunca encerra o trajeto sozinha.
- **Perda involuntária do último grupo** (a pessoa sai ou é removida do único
  grupo restante): o trajeto é **cancelado** (`cancel_reason = NO_GROUPS`) na
  mesma transação. A sessão de localização é encerrada e o status do aparelho é
  encerrado e apagado. Não sobra nada ativo que ninguém esteja autorizado a ver.
  A dona vê o motivo no app, que para o GPS e a bateria locais assim que o
  servidor **confirma** o fim (ARRIVED/CANCELLED ou 404). Sumir das listas de
  em andamento não basta: a passagem ACTIVE→OVERDUE entre as duas consultas da
  Home também faz o trajeto sumir (revisão Codex P2). Na dúvida, como num erro
  de rede, o app mantém a coleta.
- **Quem perde o acesso:** a tela do trajeto, a lista do grupo e a Home aplicam só a resposta mais recente
  (geração de leitura). Uma leitura lenta iniciada antes de o grupo ser tirado
  nunca devolve o trajeto depois do 404 (revisão Codex P2).

### Perda de participação

Na mesma transação de `leaveGroup` e `removeMember`, os trajetos **em
andamento** da pessoa compartilhados com o grupo deixam de sê-lo
(`membership_lost`). Se era o último grupo, o trajeto é cancelado como descrito
acima. As linhas dos trajetos finalizados não mudam (histórico), mas o grupo
deixa de vê-los, porque a dona não é mais membro dele.

O id do grupo vindo da URL é normalizado para minúsculas antes de comparar com
os ids do banco, na saída, na remoção individual e na lista do grupo (revisão
Codex P2). Sem isso, um uuid em maiúsculas faria o próprio grupo contar como
"outro grupo restante" e deixaria o trajeto ACTIVE sem ninguém autorizado.

Antes deste ADR, um trajeto em andamento continuava visível para o grupo de que
a dona tinha saído, e o scheduler avisava esse grupo no vencimento. Isso deixa
de acontecer.

### Push, realtime e outbox

Toda a infraestrutura existente é reutilizada. O payload da outbox continua só
com ids, e o `groupId` dele é o principal (agregação).

**Destinatários calculados na entrega** (`journey-audience.ts`):

- **realtime** de trajeto (`JOURNEY_CREATED`, `ARRIVED`, `CANCELLED`,
  `OVERDUE`, `LOCATION_UPDATED`, `DESTINATION_AREA_ENTERED`) e
  `ACTIVITY_DEVICE_STATUS_UPDATED` de trajeto vão para o dono e os membros
  atuais dos grupos associados **naquele momento**. Cada pessoa recebe **um**
  envelope, com o mesmo `eventId` e o `groupId` de um grupo **dela**;
- **push** (`PUSH_JOURNEY_OVERDUE`, `PUSH_JOURNEY_DESTINATION_AREA_ENTERED`)
  vai para os membros atuais dos grupos associados, exceto a dona,
  **deduplicados por token**: um aparelho em vários grupos recebe uma
  notificação por evento, com o `groupId` de um grupo do dono do aparelho.

Os retries legítimos da outbox continuam at-least-once, como em todo push. O
reenvio recalcula os destinatários com a mesma deduplicação. Quem saiu de todos
os grupos do trajeto entre o commit e a entrega não recebe.

`JOURNEY_GROUP_REMOVED` (novo, realtime, só ids) vai **apenas** para os membros
do grupo tirado e para a dona, com o id **desse** grupo. Os apps antigos ignoram
o tipo, e o app novo recarrega e mostra "não está disponível para você".

Auditoria: `JOURNEY_CREATED` ganha `groupCount` (número). `JOURNEY_GROUP_REMOVED`
registra `source: owner | membership_lost`. `JOURNEY_CANCELLED` automático traz
`reason: no_groups`. Nenhum nome ou id de grupo entra na metadata (o `group_id`
da linha de auditoria é o do agregado, como sempre).

Nenhum evento novo de push foi criado: início, chegada, cancelamento e remoção
seguem só por realtime, como no ADR 0009.

### Consentimentos

Nenhum consentimento existente é ampliado automaticamente:

- **localização ao vivo:** opt-in por trajeto, como sempre. Com vários grupos, o
  texto diz "os membros dos grupos escolhidos";
- **bateria e conexão (ADR 0020):** o consentimento prévio foi dado para "seu
  grupo". Com mais de um grupo, o app **não** inicia o compartilhamento
  automaticamente. A pessoa ativa na tela do trajeto, que nomeia os grupos que
  verão ("…com os grupos Família, Amigos…"). Com um grupo, nada muda;
- `ACCESS_BACKGROUND_LOCATION` continua proibida. Nenhuma permissão nova.

### Bateria e conectividade

Continua havendo um compartilhamento por trajeto. Leitura e realtime seguem os
grupos associados. A varredura e a saída de grupo só encerram o
compartilhamento quando a dona não está em **nenhum** grupo do trajeto
(normalmente o trajeto já foi cancelado por falta de grupos).

### Exportação e retenção

A exportação de dados traz `groupIds` em cada trajeto da própria pessoa. A
associação é apagada junto com o trajeto (cascade), sem retenção própria. Ao
tirar um grupo, a associação é apagada: não guardamos quem via.

## Compatibilidade

- **App 0.1.0 (6):**
  - cria com `groupId` e funciona com a flag ligada ou desligada;
  - lê `groupId`/`groupName` no formato de sempre;
  - recebe os eventos `JOURNEY_*` com o envelope de sempre;
  - ignora `JOURNEY_GROUP_REMOVED` e os campos novos;
  - os pushes têm os mesmos tipos e dados.
- **App novo com API antiga:** `GET /journeys/capabilities` responde 404, e o
  app usa um grupo, enviado como `groupId`.
- **Trajetos anteriores:** o backfill os associa ao grupo de criação, se a
  dona ainda for membro. Ficam idênticos para quem continua autorizado a vê-los.
- **App 0.1.0 (6) da dona de um trajeto cancelado pela migration:** a migration
  não emite realtime (a API anterior, ainda no ar, entregaria o evento ao grupo
  antigo). O app para o GPS no primeiro envio recusado (409) e a bateria na
  primeira amostra recusada. Também para ao voltar ao primeiro plano
  (`resync`: sessão `STOPPED`). Ao reabrir, vê o trajeto como cancelado.
  Nenhuma mudança no app foi necessária.
- **Flag desligada depois de ligada:** os trajetos com vários grupos continuam
  visíveis por todos os seus grupos e podem perder grupos. Só a criação com
  vários grupos é recusada.

## Limitações e riscos residuais

- **Notificações já entregues não podem ser retiradas.** Isso vale para push
  e realtime recebidos antes da saída, da remoção ou da migration, e para
  quaisquer avisos já exibidos no aparelho de outra pessoa. Também vale para
  uma notificação de atraso entregue antes de um grupo ser tirado. O servidor
  só garante que **nada novo** chega a quem perdeu a autorização.
- **Janela até o primeiro envio recusado:** num trajeto cancelado pela
  migration, o GPS da dona continua ativo no aparelho até o próximo envio,
  recusado pelo servidor, ou até a volta ao primeiro plano. Nenhum ponto é
  aceito nem mostrado a ninguém nesse intervalo.
- **Finalizado antigo aberto por link:** fora dos 50 mais recentes do grupo,
  a tela aberta de quem perdeu o acesso só se atualiza na próxima recarga, ao
  reconectar ou voltar ao app. A API já responde 404.
- **Volta ao grupo durante o deploy:** se a dona sair (pela API anterior) e
  voltar ao grupo por convite antes do primeiro ciclo de reconciliação, a
  associação antiga volta a valer, porque ela é de novo membro atual. Exige as
  duas ações dentro de um ciclo do scheduler, só durante o deploy.
- **App 0.1.0 (6) em mais de um grupo do trajeto:**
  - recebe o evento uma vez, com um só dos grupos;
  - a tela "Trajetos de <grupo>" do outro grupo só se atualiza ao reconectar ou
    voltar ao app;
  - o app novo recarrega com qualquer evento de trajeto.
- **Push de atraso já entregue:** não é desfeito se o grupo for tirado depois.
- **Mais consultas por evento de trajeto:** cerca de 2 por entrega (a lista de
  destinatários é calculada na entrega), aceitáveis nos volumes atuais.

## Alternativas consideradas

- **Um trajeto por grupo:** rejeitado. Violaria "um trajeto não finalizado por
  usuário" e duplicaria prazo, vencimento, GPS, bateria e avisos.
- **Remover o índice único por usuário:** rejeitado pelo mesmo motivo.
- **Coluna `group_ids uuid[]` em `safe_journeys`:** rejeitada. Não tem
  integridade referencial nem cascade por grupo, e dificulta índice e consulta
  por grupo.
- **Tornar `safe_journeys.group_id` anulável (SET NULL):** rejeitado. Quebraria
  o `groupId` não nulo que o app 0.1.0 (6) espera, e manteria trajetos órfãos.
- **Remoção do último grupo cancela sozinha:** rejeitado para a ação explícita.
  Cancelar é uma decisão separada, com confirmação própria.
- **Soft delete da associação (`removed_at`):** rejeitado. Guardaria sem
  necessidade quem via o trajeto e não há como readicionar um grupo.

## Consequências

Positivas:

- a mesma ida pode ser acompanhada por família e trabalho sem duplicar nada;
- o acesso é recalculado a cada leitura e entrega;
- sair de um grupo encerra a exposição a ele;
- o app antigo segue funcionando.

Negativas:

- mais uma tabela e um gatilho (fora do schema do Drizzle, documentado aqui e
  na migration);
- algumas consultas a mais por evento de trajeto;
- a criação com vários grupos depende de a flag estar ligada no ambiente.
