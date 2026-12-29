# Limpeza de retenção em produção — runbook

Executa `privacy:cleanup` (ver `docs/privacy/retention-policy.md`) uma vez por
dia num serviço cron do Railway, separado da API.

## Como funciona

| Item         | Valor                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------- |
| Serviço      | `privacy-cleanup` (mesmo projeto e ambiente da API)                                               |
| Imagem       | A mesma da API (`apps/api/Dockerfile`), configurada por `apps/api/railway.cleanup.json`           |
| Comando      | `node dist/scripts/privacy-cleanup.js` — **não** aplica migrations (quem aplica é a API)          |
| Agenda       | `30 6 * * *` (UTC) = 03:30 em Brasília, fora do horário de uso                                    |
| Reinício     | `NEVER`: uma falha não reexecuta em loop; a próxima tentativa é a do dia seguinte                 |
| Variáveis    | Só `DATABASE_URL` (referência à do banco). Nenhum segredo da API (JWT, push, e-mail)              |
| Concorrência | Advisory lock `hashtext('safecircle.privacy_cleanup')`; quem não obtém o lock sai sem alterar     |
| Custo        | Cobrança por uso do próprio Railway enquanto o job roda (segundos por dia); sem serviço pago novo |

Cada etapa só remove o que **já encerrou e passou do prazo**. Alertas,
check-ins, trajetos e compartilhamentos ACTIVE, e a outbox PENDING/PROCESSING,
nunca são tocados.

## Simulação (somente leitura)

```bash
pnpm privacy:cleanup:preview   # = privacy-cleanup.ts --dry-run
```

Roda numa transação `READ ONLY` — o Postgres recusa qualquer escrita. Imprime
uma linha JSON `privacy_cleanup_preview` com:

- `results`: o que cada etapa removeria, com as mesmas chaves da execução real;
- `cascade`: linhas que sairiam por FK em cascata (vínculos de grupo, pontos de
  trajetos atrasados, histórico de refresh das sessões removidas…);
- `preserved`: o que está em andamento e não será tocado.

Um teste automatizado garante que a simulação e a execução contam igual.

## Monitoramento

Eventos (uma linha JSON cada, campo `event`):

| Evento                      | Significado                                  | Ação                             |
| --------------------------- | -------------------------------------------- | -------------------------------- |
| `privacy_cleanup_started`   | Lock obtido, começando                       | —                                |
| `privacy_cleanup_completed` | Todas as etapas OK, com contagens e duração  | —                                |
| `privacy_cleanup_failed`    | Alguma etapa falhou (`failedSteps`)          | Investigar no mesmo dia          |
| `privacy_cleanup_skipped`   | Outra execução segurava o lock               | Normal se houve execução manual  |
| `privacy_cleanup_crashed`   | Erro antes das etapas (conexão, por exemplo) | Verificar banco e `DATABASE_URL` |

Verificação diária enquanto não houver alerta automático: no Railway, o último
run do serviço `privacy-cleanup` deve ter saído com código 0 e registrado
`privacy_cleanup_completed`. Dois dias seguidos sem `completed` = incidente.

## Primeira execução

1. Backup novo (`backup-e-ativacao.md`) e restauração validada em cópia isolada.
2. Na cópia: `--dry-run`, depois a execução real; contagens devem coincidir.
3. Na produção: só `--dry-run`. O proprietário confirma as contagens.
4. Execução real em produção (manual, pelo serviço cron com "Run now" ou `railway ssh`).
5. Conferência: integridade referencial, nada ativo afetado, contagens iguais às confirmadas.
6. Só então o agendamento diário fica ligado.

## Recuperação

A limpeza é definitiva no banco em uso. Se removeu algo indevido:

1. **Pare a agenda**: remova o `cronSchedule` do serviço (ou suspenda o serviço).
2. Identifique o dia e a etapa pelo evento `privacy_cleanup_completed`.
3. Restaure o backup anterior à execução **numa cópia isolada** (nunca sobre a produção).
4. Extraia da cópia só as linhas afetadas e reinsira-as na produção numa
   transação, respeitando a ordem das FKs (pai antes de filho). Exige
   autorização do proprietário, pois reintroduz dados pessoais.
5. Corrija o critério, cubra com teste e só então religue a agenda.

Backups guardam dados já apagados por até 6 meses (`backup-e-ativacao.md`);
a restauração parcial é o único caminho de volta.
