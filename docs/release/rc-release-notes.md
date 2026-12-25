# SafeCircle 0.1.0-rc.1 — release notes internas

Primeiro Release Candidate. Não é `1.0.0` e não foi publicado nas lojas.
Classificação: **RC PREPARED — DEVICE VALIDATION PENDING** (ver
`rc-evidence.md` e `release-blockers.md`).

## Funcionalidades (Phases 1–8)

- **Conta e sessões**: cadastro com e-mail e senha, login, restauração de
  sessão, logout; listar e revogar as próprias sessões ("sair dos outros
  aparelhos").
- **Grupos de confiança**: criar, renomear, convidar por e-mail, aceitar ou
  recusar convites, papéis OWNER/ADMIN/MEMBER, remover membros, sair;
  **transferir a propriedade** (novo nesta RC).
- **Alerta de emergência (SOS)**: acionamento por pressionar-e-segurar,
  idempotente; localização inicial opcional; confirmações do grupo ("vi",
  "estou indo"); encerrar ou cancelar (acionamento acidental).
- **Notificações push**: SOS, check-in vencido, trajeto atrasado; conteúdo
  fixo, sem nome ou localização.
- **Tempo real**: WebSocket autenticado com eventos de alerta, grupo,
  check-in, trajeto e localização (só ids).
- **Localização ao vivo**: durante alerta ou trajeto, opt-in, em primeiro
  plano; mapa para o grupo; encerra com o alerta/trajeto.
- **Check-in de segurança**: prazo de 5 min a 24 h; vencimento decidido pelo
  servidor; o grupo é avisado.
- **Trajeto seguro**: previsão de chegada, destino textual, atraso avisado ao
  grupo; localização ao vivo opcional. Atraso não vira SOS.

## Hardening e operação (Phases 9–12)

- Request ID e error ID em toda resposta; logs estruturados com redaction;
  `/health`, `/ready`, `/metrics` (protegido); trilha de auditoria.
- Outbox transacional: push, realtime e auditoria gravados na mesma transação
  do domínio e entregues por worker com retry, backoff e dead-letter. Entrega
  **at-least-once**.
- Segurança: senha mínima 12, Argon2id, freio por conta, rotação de refresh com
  detecção de reuso, validação de sessão por requisição, JWT em allow-list,
  produção fail-fast, CORS por allow-list, cabeçalhos de segurança, limite de
  corpo, WebSocket com validação de Origin e sessão, exportação dos próprios
  dados, retenção consolidada (`pnpm privacy:cleanup`), CI com menor privilégio,
  actions por SHA, auditoria de dependências, Dependabot e CodeQL.
- **Exclusão de conta** (novo nesta RC): fluxo em etapas no app, com senha;
  bloqueia enquanto houver grupo próprio com outros membros ou emergência em
  andamento; apaga o que é da pessoa, preserva o que é de terceiros, anonimiza
  a auditoria.
- E2E da API (21 cenários contra processo real), smoke (`pnpm smoke:api`),
  `pnpm release:check`, flows Maestro escritos, `eas.json` com três perfis.

## Decisão sobre localização em segundo plano

**Opção B — a v1 permanece foreground-only.** Não foi possível validar
background location em aparelhos físicos neste ambiente, e implementar pela
metade seria pior do que não implementar: a UI informa que a localização ao
vivo é atualizada enquanto o SafeCircle está aberto, as permissões de
background estão bloqueadas na configuração nativa e as declarações das lojas
dizem que não há coleta em segundo plano. Detalhes no ADR 0013 §5.

> **Substituída em 2026-09-17 pelo ADR 0015:** o compartilhamento continua com
> a tela bloqueada e em segundo plano por meio de um serviço em primeiro plano
> (notificação fixa), sem `ACCESS_BACKGROUND_LOCATION`. Só começa com o app
> aberto e por toque da pessoa; fechar o app encerra.

## Limitações

- Localização ao vivo começa só com o app aberto; continua com a tela
  bloqueada (serviço em primeiro plano, ADR 0015) e para se o app for fechado
  ou o sistema encerrar o processo.
- Rate limiting e freio de login são por instância (réplicas multiplicam o teto).
- Push é at-least-once: pode chegar duplicado raramente.
- Coordenadas vêm do GPS do aparelho e não são verificadas (spoofing possível).
- Sem MFA, sem troca de senha, sem recuperação de conta.
- Exportação de dados só pela API (sem tela).
- Enumeração de contas possível pelo cadastro (409), limitada por rate limit.
- Worker da outbox roda no processo da API.

## Known issues

| ID        | Severidade | Descrição                                                                                                | Estado              |
| --------- | ---------- | -------------------------------------------------------------------------------------------------------- | ------------------- |
| KNOWN-001 | MEDIUM     | Rate limit por instância                                                                                 | ACCEPTED            |
| KNOWN-002 | MEDIUM     | Push at-least-once pode duplicar raramente                                                               | ACCEPTED            |
| KNOWN-003 | MEDIUM     | GPS pode ser spoofed                                                                                     | ACCEPTED            |
| KNOWN-004 | MEDIUM     | Localização ao vivo só em primeiro plano — substituída pelo ADR 0015 (serviço em primeiro plano)         | RESOLVED (ADR 0015) |
| KNOWN-005 | MEDIUM     | Sem troca/recuperação de senha                                                                           | ACCEPTED (Phase 13) |
| KNOWN-006 | LOW        | Sem MFA                                                                                                  | ACCEPTED            |
| KNOWN-007 | LOW        | Enumeração via cadastro (409)                                                                            | ACCEPTED            |
| KNOWN-008 | LOW        | Exportação de dados sem tela no app                                                                      | ACCEPTED (Phase 13) |
| KNOWN-009 | LOW        | Séries de métricas crescem com rotas/status novos (não com usuários) — 442→500 sob carga, estável depois | ACCEPTED            |

## Em revisão — SOS discreto v1 (ADR 0018)

Ainda **não** publicado: PR "feat: adiciona SOS discreto", sem deploy da API e
sem AAB novo.

- **SOS discreto**: mesmo alerta de emergência (`activationMode = DISCREET`),
  acionado por uma área neutra na Home (segurar ~2 s, depois ~3 s com
  Cancelar). Confirmação pequena ("Solicitação enviada.") só após o servidor
  responder, sem abrir a tela de alerta. Desligado por padrão; ativação
  explícita e teste do gesto sem envio em "SOS discreto".
- **Para o grupo nada muda**: mesmo push, mesmo realtime, mesma severidade e
  mesmas respostas. O modo só aparece para quem acionou.
- **Compatibilidade**: clientes antigos (sem o campo) continuam criando SOS
  normal. Migration `0012_discreet_sos` só adiciona o enum e a coluna com
  default `STANDARD`.
- **Localização**: sem mudança. O discreto não liga a localização ao vivo, e a
  notificação fixa do Android continua quando ela é ligada.

## Em revisão — Escalonamento automático de SOS v1 (ADR 0019)

Ainda **não** publicado: PR "feat: escalonamento automático de SOS", sem deploy,
sem build e sem mudança no teste interno 0.1.0 (6).

- **O que faz** (com `SOS_ESCALATION_ENABLED=true`, desligado por padrão): até
  três reforços de push para o grupo, 30, 60 e 120 s depois de um SOS sem
  confirmação humana. Vale para SOS normal e discreto.
- **Para quando:** um membro confirma (ESTOU INDO, ACIONEI EMERGÊNCIA, VI
  explícito), o criador encerra, ou não há outros membros.
- **Não faz:** criar alerta novo, encerrar sozinho, SMS/WhatsApp/ligação ou
  contato com serviços oficiais. O SafeCircle não substitui serviços oficiais de
  emergência.
- **Compatibilidade:** o app 0.1.0 (6) recebe os reforços e abre o alerta ao
  tocar. O VI desse app **não** interrompe os reforços, porque não se distingue
  do visto automático; ESTOU INDO e ACIONEI EMERGÊNCIA interrompem.
- **Limitações conhecidas:** um push já aceito pelo provedor não pode ser
  retirado; o reforço sai até ~5 s depois do prazo, mais o tempo de entrega.
- **Migration:** `0013_sos_escalation`, só adições.

## Em revisão — Status de bateria e conectividade v1 (ADR 0020)

Ainda **não** publicado: PR "feat: status de bateria e conectividade v1", sem
deploy, sem build e sem mudança no teste interno 0.1.0 (6).

- **O que faz** (com `ACTIVITY_DEVICE_STATUS_ENABLED=true`, desligado por
  padrão, e com consentimento de quem compartilha): o grupo vê a bateria, o
  carregamento e a última comunicação do celular durante SOS e Trajeto Seguro.
- **Consentimento:** prévio, opcional, desligado por padrão, revogável na tela
  da atividade. No SOS discreto nada aparece durante o gesto. O treino do gesto
  nunca envia.
- **Honestidade:** sem comunicação há 2 min → "Sem atualização recente" e
  "Última bateria informada"; nunca "OFFLINE" ou "desligado".
- **Privacidade:** só a última amostra; apagada ao encerrar, revogar ou após
  24 h. Nada de rede, operadora, IP ou identificador de hardware. Nenhum push.
- **Compatibilidade:** o app 0.1.0 (6) continua igual; o app novo esconde a
  seção contra uma API sem o recurso.
- **Revogação offline durável:** parar sem conexão é gravado no aparelho (só
  identificadores, por conta) e confirmado com o servidor quando a conexão
  volta, mesmo se o app for fechado ou o celular reiniciar.
- **Limitação:** com a tela bloqueada, só envia se a localização ao vivo estiver
  ligada; app fechado não envia.
- **Migration:** `0014_activity_device_status`, só adições. **Dependência:**
  `expo-battery ~57.0.3`, sem permissão nova.

## Pendências para declarar `RC READY`

- Executar `manual-device-test-plan.md` em Android e iOS físicos (push,
  permissões, GPS, foreground/background, offline, deep links).
- Gerar builds EAS (`preview`) com credenciais do proprietário e registrar a
  provenance em `rc-evidence.md`.
- Percorrer `docs/security/repository-security.md` e o checklist de release.

## Fora desta RC (Phase 13)

Publicação nas lojas, política de privacidade final, troca/recuperação de
senha, tela de exportação, crash reporting (recomendado avaliar), domínio e
TLS definitivos, backups gerenciados, secrets manager.
