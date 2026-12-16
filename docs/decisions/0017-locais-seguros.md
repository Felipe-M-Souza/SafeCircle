# ADR 0017 — Locais Seguros sem rastreamento permanente

Status: proposto — 2026-12-16 (PR "feat: locais seguros integrados ao trajeto")
Estende: ADR 0009 (trajeto seguro) e ADR 0015 (localização com a tela bloqueada)

## Problema

O destino do Trajeto Seguro era só um texto livre ("Casa"). O grupo não tinha
como saber que a pessoa chegou perto do destino até ela tocar em CHEGUEI EM
SEGURANÇA, e a pessoa redigitava os mesmos destinos a cada trajeto.

A solução óbvia — uma geofence permanente em volta de casa — é exatamente o
tipo de recurso que transforma um app de segurança em ferramenta de
vigilância: localização coletada o tempo todo, alertas ao sair de casa,
`ACCESS_BACKGROUND_LOCATION`. Isso viola o princípio 4.5 do produto e o ADR 0015.

## Decisão

1. **Local Seguro** = nome + ponto + raio (50..1000 m, padrão 150 m), do
   próprio usuário (`safe_places`, FK `ON DELETE CASCADE` para `users`).
   - Limite de 20 por pessoa, garantido no servidor com `SELECT … FOR UPDATE`
     na linha do usuário (criações concorrentes não passam do limite).
   - CRUD **owner-only**: local de outra pessoa responde `404` (anti-IDOR,
     sem revelar existência). Schemas `strict` (sem mass assignment de
     `userId`). Rate limit de escrita: 30/min.
   - A lista não devolve coordenadas; só o detalhe (para editar no mapa).
   - Membros do grupo **nunca** listam nem veem Locais Seguros de outra pessoa.
2. **Destino do trajeto**: nenhum, texto livre (`destinationLabel`) ou Local
   Seguro (`destinationSafePlaceId`, exclusivos entre si). Ao criar o trajeto
   o servidor copia um **snapshot** (nome em `destination_label`, ponto e raio
   em `destination_latitude/longitude/radius_meters`). Editar ou excluir o
   Local Seguro depois não altera trajetos existentes (`ON DELETE SET NULL` na
   referência; a detecção usa o snapshot). A API do trajeto expõe nome, tipo e
   raio — **nunca** as coordenadas do destino.
3. **Detecção de entrada só durante o trajeto, só no servidor.** Quando chega
   um ponto do compartilhamento ao vivo de um trajeto ACTIVE/OVERDUE (ADR 0015:
   sessão iniciada pela pessoa, com sinal visível do sistema), o servidor
   calcula a distância (Haversine, raio médio da Terra 6 371 008,8 m; a borda
   conta como dentro). Não há geofence no aparelho, nem leitura fora de um
   trajeto, nem `ACCESS_BACKGROUND_LOCATION`.
4. **Uma vez por trajeto, à prova de retry e concorrência.** A entrada é
   registrada por `UPDATE … SET destination_area_entered_at = now() WHERE id =
… AND destination_area_entered_at IS NULL AND status IN (ACTIVE, OVERDUE)`,
   na mesma transação do ponto e dos efeitos do outbox. Só um `UPDATE` vence
   (o Postgres reavalia o `WHERE` depois do lock da linha); retry com o mesmo
   `clientUpdateId` não insere ponto novo e não reavalia.
5. **Entrar na área NÃO é chegada.** O trajeto continua ACTIVE (ou OVERDUE);
   ARRIVED só com CHEGUEI EM SEGURANÇA. Os textos nunca dizem "chegou em
   segurança":
   - push: "Chegou perto do destino" / "Felipe entrou na área de Casa.";
   - dono: "Você entrou na área do destino. Confirme quando estiver em segurança.";
   - membros: "Felipe entrou na área do destino. A confirmação de segurança
     ainda está pendente."
6. **Efeitos sem coordenadas.** Evento `JOURNEY_DESTINATION_AREA_ENTERED`:
   - push para o grupo (exceto quem está no trajeto), com nomes carregados na
     entrega; se o trajeto já foi encerrado quando o push é entregue, nada é
     enviado;
   - realtime só com `journeyId`, `groupId`, `userId`;
   - auditoria `journey.destination_area_entered` e `safe_place.created /
updated / deleted`, sem nome, coordenadas ou raio;
   - métricas sem rótulos: `safecircle_safe_places_created_total`,
     `safecircle_journey_destination_area_entered_total`.
7. **Mobile.** "Usar localização atual" faz uma leitura pontual com permissão
   de primeiro plano; o ponto também pode ser escolhido tocando no mapa. As
   telas mostram nomes e raios, nunca coordenadas.

## Fora de escopo (deliberadamente)

Tracking 24/7, aviso ao sair de casa fora de um trajeto, geofence permanente,
marcar ARRIVED automaticamente, geocoding/endereços, compartilhar Locais
Seguros com o grupo.

## Consequências

- A detecção depende de o trajeto ter compartilhamento ao vivo ligado; sem
  ele, o Local Seguro serve só como destino nomeado (o app avisa isso).
- A precisão do GPS não entra no cálculo: um ponto impreciso perto da borda
  pode disparar a entrada um pouco antes. Como entrar na área não confirma
  nada, o erro é barato; a confirmação continua humana.
- Coordenadas do destino passam a existir em `safe_journeys` (snapshot),
  removidas junto com o trajeto pelo `journey:cleanup` (90 d) e pela exclusão
  de conta; aparecem no export do próprio dono.

## Testes

`apps/api/tests/safe-places.test.ts` (CRUD, anti-IDOR, limite e concorrência,
validações, cascata, export, snapshot, borda, retry, concorrência de pontos,
atomicidade do outbox, push e realtime sem coordenadas),
`apps/api/e2e/safe-places.e2e.ts` (cenário ponta a ponta) e os testes mobile
de `screens/safe-places`, `NewJourneyScreen` e `JourneyDetailsScreen`.
