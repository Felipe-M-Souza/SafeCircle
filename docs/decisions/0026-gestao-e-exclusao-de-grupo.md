# ADR 0026 — Gestão, exclusão e foto do grupo

- **Status:** proposto (missão 05.03), aguardando homologação física
- **Data:** 2026-12-29

## Contexto

O detalhe do grupo já permitia renomear, convidar, mudar papéis, remover
membros e transferir a propriedade. Faltava excluir o grupo (o único caminho
era excluir a conta sendo a única pessoa do grupo) e identificar o grupo
visualmente.

## Auditoria das relações (antes de implementar)

| Tabela                                                                                  | Relação com `trusted_groups`                                         | Efeito da exclusão                                                                                                                                           |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `group_memberships`                                                                     | FK cascade                                                           | apagadas: todos perdem o acesso                                                                                                                              |
| `group_invitations`                                                                     | FK cascade                                                           | apagados: aceitar um convite pendente dá 404                                                                                                                 |
| `emergency_alerts` (+ confirmações, sessões, pontos, escalonamento, status do aparelho) | FK cascade                                                           | apagados. **ACTIVE bloqueia**                                                                                                                                |
| `safety_checkins`                                                                       | FK cascade                                                           | apagados. **ACTIVE/OVERDUE bloqueia**                                                                                                                        |
| `safe_journeys.group_id`                                                                | FK cascade + gatilho `trusted_groups_repoint_journeys_before_delete` | trajeto também ligado a outro grupo: reapontado e preservado; só deste grupo: apagado. **ACTIVE/OVERDUE bloqueia**, inclusive quando este grupo é secundário |
| `safe_journey_groups`                                                                   | FK cascade                                                           | vínculo apagado                                                                                                                                              |
| `trusted_group_photos` (novo)                                                           | FK cascade                                                           | apagada                                                                                                                                                      |
| `audit_events.group_id`                                                                 | SET NULL                                                             | a trilha fica, sem o grupo                                                                                                                                   |
| `outbox_events.group_id`                                                                | sem FK                                                               | eventos já enfileirados terminam normalmente; os handlers toleram recurso inexistente                                                                        |
| Preferência do grupo do SOS discreto (aparelho, PR #92)                                 | local                                                                | `shortcutGroupFor` cai no primeiro grupo disponível; o envio sempre passa pela confirmação, que mostra o grupo; a tela de exclusão avisa para escolher outro |

## Decisões

1. **Só o OWNER exclui.**
   - ADMIN e MEMBER recebem 403; quem não é membro recebe 404 (anti-IDOR).
   - Não há delegação ao ADMIN na v1. "Autorização explícita do proprietário"
     exigiria um fluxo de pedido e aprovação (estado, expiração, revogação).
     Fica para depois. Hoje o caminho é transferir a propriedade.
2. **Exclusão física**, como a exclusão de conta já faz.
   - Exclusão lógica deixaria dados de localização e histórico vivos sem
     ninguém com acesso. Isso contraria a minimização (LGPD) e as retenções do
     inventário.
3. **Confirmação forte.**
   - A tela mostra as consequências antes do botão.
   - A pessoa redigita o nome do grupo; espaços extras e maiúsculas são
     ignorados.
   - O servidor confere de novo e responde 400 `GROUP_DELETE_CONFIRMATION_MISMATCH`.
4. **Bloqueio por atividade em andamento.**
   - Resposta: 409 `GROUP_DELETION_BLOCKED_BY_ACTIVE_RESOURCES`, só com
     contagens.
   - `GET /groups/:id/deletion-preview` deixa a tela explicar antes.
5. **Corrida e duplicidade.**
   - A linha do grupo é travada com `FOR UPDATE` antes das verificações.
   - Um SOS, check-in ou trajeto criado ao mesmo tempo espera o lock e falha na
     FK.
   - Um segundo pedido de exclusão espera e recebe 404. Testado com pedidos
     paralelos: um 204 e um 404, nunca 500.
6. **Realtime.**
   - Um `GROUP_MEMBERSHIP_CHANGED` **direcionado a cada membro**, enfileirado no
     mesmo commit. Depois da exclusão não há mais "membros do grupo" a
     consultar.
   - O app recarrega a lista e o detalhe. Se o detalhe estiver aberto, mostra
     "Este grupo não existe mais".
7. **Foto do grupo.**
   - Reaproveita toda a infraestrutura da foto de perfil (ADR 0022): a
     normalização (`normalizeProfilePhoto`, que descarta EXIF e GPS), o limite
     de processamento simultâneo, os limites de taxa, o ETag com pré-condição
     (If-Match / If-None-Match) e o **mesmo interruptor**
     `PROFILE_PHOTOS_ENABLED`.
   - Tabela própria em bytea; nenhum serviço novo.
   - No app, a mesma loja em memória (`ProfilePhotoStore`, outra instância),
     com limpeza no logout.
   - Escrita por OWNER/ADMIN e leitura por membros.
   - O lock de escrita é `FOR NO KEY UPDATE`: não atrasa um SOS no mesmo
     grupo.

## Consequências

- Migration aditiva (cria `trusted_group_photos`). A API anterior continua
  funcionando com ela (rollback da API sem rollback do banco), o que foi
  ensaiado no PostgreSQL 18.
- Com o interruptor das fotos já ligado em produção, a foto do grupo fica
  disponível assim que a API nova subir. Desligá-lo esconde as fotos de perfil
  e as de grupo juntas.
- A exclusão é irreversível. O texto da tela diz isso antes do botão.

## Adendo — ordem de locks (revisão Codex, #96)

A exclusão trava primeiro as **participações** do grupo (`FOR UPDATE`, por
id) e só depois a linha do grupo. É a mesma ordem da criação de trajeto, que
trava as participações (`FOR SHARE`) antes de inserir com FK no grupo. A ordem
inversa (grupo primeiro) causava deadlock e HTTP 500 quando as duas operações
coincidiam.

Antes de travar, o papel de OWNER é conferido sem lock, para que quem não é
dono não trave nada. Depois de travar, papel, nome e bloqueios são conferidos
de novo.

Teste: oito rodadas concorrentes de criação de trajeto e exclusão. Sempre há
um vencedor coerente: 201 com 409, ou 204 com 404; nunca 500. O teste falha
na ordem antiga.
