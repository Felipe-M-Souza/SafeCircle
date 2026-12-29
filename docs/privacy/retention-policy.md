# Política de retenção — SafeCircle

Consolidação (Phase 11) das decisões de retenção tomadas fase a fase, mais as
que ainda faltavam. Regra de ouro, válida para toda categoria:

> **Nada que está ativo, pendente ou em processamento é apagado.** Só o que já
> encerrou e passou do prazo.

Execução: um único comando encadeia todas as políticas. Em produção ele roda
num serviço cron do Railway (agenda, monitoramento e recuperação em
`docs/operations/limpeza-retencao.md`):

```bash
pnpm privacy:cleanup           # remove
pnpm privacy:cleanup:preview   # só conta, em transação READ ONLY
```

Execuções simultâneas são impedidas por advisory lock; a simulação usa os
mesmos critérios e um teste garante que ela conta exatamente o que a execução
remove.

Cada etapa é independente; falha em uma não impede as outras, e o processo
termina com exit code diferente de zero nomeando a etapa. O resumo mostra
categoria e quantidade — nunca um registro individual.

## Prazos em vigor

| Categoria                                            | Prazo                                                                      | Conta a partir de            | Etapa em `privacy:cleanup`                            | Decidido em |
| ---------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------- | ----------- |
| Localização inicial do alerta                        | 30 dias                                                                    | Encerramento do alerta       | `localizacao_alertas`                                 | ADR 0007    |
| Pontos e sessões de localização ao vivo (alerta)     | 30 dias                                                                    | Encerramento do alerta       | `localizacao_alertas`                                 | ADR 0007    |
| Pontos e sessões de localização do trajeto           | 30 dias (ARRIVED/CANCELLED); trajeto OVERDUE: junto com o trajeto, 90 dias | Encerramento do trajeto      | `trajetos`                                            | ADR 0009    |
| Check-ins finalizados (SAFE/CANCELLED/OVERDUE)       | 90 dias                                                                    | Finalização                  | `checkins`                                            | ADR 0008    |
| Trajetos finalizados (ARRIVED/CANCELLED/OVERDUE)     | 90 dias                                                                    | Finalização                  | `trajetos`                                            | ADR 0009    |
| Trilha de auditoria                                  | 180 dias                                                                   | Criação do evento            | `auditoria`                                           | ADR 0010    |
| Outbox — eventos PROCESSED                           | 30 dias                                                                    | Processamento                | `outbox`                                              | ADR 0011    |
| Entregas de push (ticket e resultado do recibo)      | 30 dias                                                                    | Envio                        | `entregas_push`                                       | ADR 0023    |
| Outbox — eventos DEAD                                | 90 dias                                                                    | Entrada em dead-letter       | `outbox`                                              | ADR 0011    |
| Sessões expiradas ou revogadas                       | 30 dias                                                                    | Expiração/revogação          | `autenticacao`                                        | ADR 0012    |
| Última amostra de bateria/conectividade              | Imediato ao encerrar/revogar; 24 h sem renovação                           | Encerramento ou último envio | `status_aparelho` (e varredura da API a cada minuto)  | ADR 0020    |
| Revogação pendente no aparelho (só identificadores)  | Até a confirmação do servidor ou prova de inaplicável                      | Revogação feita sem conexão  | — (no aparelho)                                       | ADR 0020    |
| Registro de compartilhamento encerrado (sem amostra) | 30 dias                                                                    | Encerramento                 | `status_aparelho`                                     | ADR 0020    |
| Histórico de refresh tokens rotacionados             | Até expirar (30 dias após a rotação)                                       | Rotação                      | `autenticacao`                                        | ADR 0012    |
| Foto de perfil (opcional)                            | Até a pessoa remover ou excluir a conta                                    | Envio                        | — (remoção imediata pela pessoa; cascade na exclusão) | ADR 0022    |
| Foto do grupo (opcional)                             | Até OWNER/ADMIN remover ou o grupo ser excluído                            | Envio                        | — (remoção imediata; cascade na exclusão do grupo)    | ADR 0026    |
| Fotos de outras pessoas no aparelho                  | Só em memória: saem no logout/troca de conta; até 10 min sem reconfirmação | Download                     | — (no aparelho)                                       | ADR 0022    |

Por que 30 dias para sessões encerradas e não zero: a linha revogada, com o
motivo (`LOGOUT`, `REFRESH_REUSE`, `SESSION_LIMIT`…), é evidência em uma
investigação de takeover. Depois de um mês ela só ocupa espaço.

## O que NUNCA é apagado por retenção

| Item                                 | Motivo                                                  |
| ------------------------------------ | ------------------------------------------------------- |
| Alertas, check-ins e trajetos ACTIVE | São a operação em andamento (OVERDUE expira em 90 dias) |
| Outbox PENDING/PROCESSING            | É trabalho a fazer; apagar é perder o efeito (ADR 0011) |
| Sessões ativas                       | O usuário está logado                                   |
| Alertas encerrados (registro em si)  | Ver "sem prazo definido" abaixo                         |
| Perfil, grupos, memberships          | Pertencem à conta; só saem com a exclusão de conta      |

## Sem prazo definido (decisões conscientes e pendências)

| Dado                                 | Situação                 | Decisão                                                                                                                                                             |
| ------------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Alerta encerrado (sem localização)   | Mantido indefinidamente  | **Consciente**: histórico de SOS tem valor para a pessoa e para o grupo; a parte sensível (localização) já expira em 30 d. Revisar quando houver exclusão de conta. |
| Confirmações de alerta               | Junto com o alerta       | Seguem o alerta.                                                                                                                                                    |
| Estado do encaminhamento do SOS      | Junto com o alerta       | Segue o alerta (FK em cascata, ADR 0024). Só estado e contagem, sem aparelho, token ou identidade.                                                                  |
| Convites processados/expirados       | Mantidos                 | **Pendência**: definir 90 d após processamento em fase futura; contém e-mail do convidado.                                                                          |
| Push devices inativos                | Mantidos                 | **Pendência**: token de aparelho que saiu; definir remoção após N dias inativo (a Expo invalida o token, mas a linha fica).                                         |
| Perfil (nome, e-mail, hash de senha) | Enquanto a conta existir | Depende da **exclusão de conta**, não implementada — **RELEASE BLOCKER** (ADR 0012).                                                                                |
| Logs da aplicação                    | Fora do banco            | Política da infraestrutura de logs (sugestão: 30 d). Logs não contêm senha, token, coordenada nem corpo sensível (redaction).                                       |
| Backups do banco                     | Fora do banco            | Devem seguir o menor prazo aplicável ao dado mais sensível que contêm e ser criptografados (`docs/security/release-security-checklist.md`).                         |

## Exportação e exclusão

- **Exportação** (`GET /me/privacy/export`): não altera retenção; devolve o
  estado atual dos dados próprios.
- **Exclusão de conta** (Phase 12): `POST /me/delete-account`, com a senha atual.
  Apaga o que é da pessoa (perfil, sessões, histórico de refresh, push
  devices, alertas/check-ins/trajetos próprios com localização, confirmações,
  convites, memberships e grupos em que era a única). A auditoria fica pelo
  prazo de 180 dias com o ator anonimizado. Bloqueada enquanto houver grupo
  próprio com outros membros ou emergência em andamento. Detalhes e decisão
  por entidade no ADR 0013 §3.
- **Foto de perfil (ADR 0022)**: a exportação inclui a própria foto
  normalizada (Base64, sem metadados). A exclusão de conta a apaga na mesma
  transação. Remover a foto a apaga do banco na hora. Backups seguem o prazo
  dos backups do banco: **não prometemos remoção instantânea das cópias de
  backup**. Cópias feitas por outras pessoas (captura de tela) não podem ser
  retiradas.

## Garantias verificadas por teste

`apps/api/tests/security/privacy-cleanup.test.ts` prova, contra PostgreSQL
real, que: ACTIVE nunca é removido; só o expirado de cada categoria sai;
usuários, grupos e memberships ficam intactos; o resumo não contém ids,
e-mails nem coordenadas; e uma etapa que falha é nomeada sem derrubar as demais.
