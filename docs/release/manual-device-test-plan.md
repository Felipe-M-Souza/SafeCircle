# Plano de testes manuais em aparelho — SafeCircle 0.1.0-rc.1

Testes que **dependem de plataforma** e não podem ser provados por automação
de API (Phase 12 §50–59, §89, §113–121). Cada item recebe um dos resultados:

```
PASS · FAIL · NOT EXECUTED · NOT APPLICABLE
```

**Estado desta entrega: todos os itens estão `NOT EXECUTED`.** Não havia
aparelho físico, emulador nem credenciais EAS no ambiente em que a Phase 12 foi
produzida, e este plano não é preenchido por dedução. Enquanto estiver assim, o
RC é `RC PREPARED — DEVICE VALIDATION PENDING`, não `RC READY`.

Pré-requisitos: development build (não Expo Go — push e permissões exigem build
nativa), API E2E ou staging com `PUSH_PROVIDER=expo` e `EXPO_ACCESS_TOKEN`,
duas contas (`pnpm e2e:seed`), coordenadas **sintéticas** no simulador de GPS.
Nunca usar endereço pessoal.

Matriz mínima: Android atual + Android uma versão anterior + 1 aparelho físico
Android; iOS atual + 1 iPhone físico. Sem iPhone disponível → registrar como
pendência real.

Legenda de colunas: A = Android emulador atual · A-1 = Android versão anterior
· AF = Android físico · iS = iOS simulador · iF = iPhone físico.

## 1. Instalação e identidade

| #   | Teste                                                       | A            | A-1          | AF           | iS           | iF           |
| --- | ----------------------------------------------------------- | ------------ | ------------ | ------------ | ------------ | ------------ |
| 1.1 | Build instala; nome "SafeCircle", ícone, splash             | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 1.2 | Rodapé da home mostra versão e ambiente (`0.1.0 · preview`) | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 1.3 | Bundle não contém segredos (ver §12)                        | NOT EXECUTED | —            | —            | NOT EXECUTED | —            |

## 2. Permissões — notificações

| #   | Teste                                                                   | A            | A-1          | AF           | iS           | iF           |
| --- | ----------------------------------------------------------------------- | ------------ | ------------ | ------------ | ------------ | ------------ |
| 2.1 | Primeira solicitação aparece no momento certo (não no primeiro segundo) | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 2.2 | Permitir → token registrado (`POST /me/push-devices` 201)               | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 2.3 | Negar → app segue funcionando; card explica como ativar                 | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 2.4 | Negado permanentemente → abrir Configurações do sistema e voltar ao app | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |

## 3. Permissões — localização

| #   | Teste                                                                         | A            | A-1          | AF           | iS           | iF           |
| --- | ----------------------------------------------------------------------------- | ------------ | ------------ | ------------ | ------------ | ------------ |
| 3.1 | Solicitada só ao acionar SOS / ativar compartilhamento (texto em pt-BR)       | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 3.2 | Permitir "enquanto usa" → posição capturada                                   | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 3.3 | Negar → SOS **ainda é enviado** (sem localização); UI informa                 | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 3.4 | Negado permanentemente → orientação para Configurações; SOS continua possível | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 3.5 | O sistema **não** pede "Permitir o tempo todo" — só "Ao usar o app"           | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |

## 4. GPS (coordenadas sintéticas)

| #   | Teste                                                           | A            | A-1          | AF           | iS           | iF           |
| --- | --------------------------------------------------------------- | ------------ | ------------ | ------------ | ------------ | ------------ |
| 4.1 | Localização disponível → mapa mostra a posição sintética        | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 4.2 | GPS desligado → erro claro; SOS sem localização segue           | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 4.3 | Baixa precisão → indicador de precisão exibido                  | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 4.4 | Mudança de posição → membro vê atualização em poucos segundos   | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 4.5 | Sem atualização por >1 min → indicador de posição desatualizada | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 4.6 | Parar compartilhamento → membro vê "encerrado"; coleta cessa    | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |

## 5. Tela bloqueada e segundo plano (ADR 0015)

| #   | Teste                                                                                   | A            | A-1          | AF           | iS           | iF           |
| --- | --------------------------------------------------------------------------------------- | ------------ | ------------ | ------------ | ------------ | ------------ |
| 5.1 | UI diz que a posição segue com a tela bloqueada/segundo plano e cita a notificação fixa | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 5.2 | App em segundo plano → updates **continuam** (serviço em primeiro plano)                | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 5.3 | Tela bloqueada → updates continuam; notificação fixa visível                            | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 5.4 | Com o compartilhamento ligado, aparece a notificação fixa do SafeCircle                 | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 5.5 | Tela bloqueada por 5 min: o outro aparelho continua vendo a posição avançar             | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 5.6 | App em segundo plano (outro app aberto): a posição continua atualizando                 | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 5.7 | Parar o compartilhamento remove a notificação fixa imediatamente                        | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 5.8 | Fechar o app (swipe) encerra o compartilhamento e a notificação                         | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 5.9 | Sem compartilhamento ativo, nenhuma notificação fixa e nenhum consumo de GPS            | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |

## 6. Push real (SOS, check-in vencido, trajeto atrasado — cada um)

| #   | Teste                                                                              | AF           | iF           |
| --- | ---------------------------------------------------------------------------------- | ------------ | ------------ |
| 6.1 | App em primeiro plano: notificação/atualização chega                               | NOT EXECUTED | NOT EXECUTED |
| 6.2 | App em segundo plano: notificação do sistema chega; conteúdo sem nome/local        | NOT EXECUTED | NOT EXECUTED |
| 6.3 | App fechado: notificação chega                                                     | NOT EXECUTED | NOT EXECUTED |
| 6.4 | Toque na notificação → abre a tela do recurso certo                                | NOT EXECUTED | NOT EXECUTED |
| 6.5 | Cold start pelo toque → login restaurado → tela do recurso com estado atual (REST) | NOT EXECUTED | NOT EXECUTED |
| 6.6 | Notificação duplicada (at-least-once) não quebra a UI                              | NOT EXECUTED | NOT EXECUTED |
| 6.7 | Logout desativa o aparelho; nenhum push chega depois                               | NOT EXECUTED | NOT EXECUTED |

## 7. Offline e reconexão (alertas, check-ins, trajetos, localização ao vivo)

| #   | Teste                                                                               | A            | AF           | iS           | iF           |
| --- | ----------------------------------------------------------------------------------- | ------------ | ------------ | ------------ | ------------ |
| 7.1 | Modo avião → ações falham com mensagem de rede; nada trava                          | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 7.2 | SOS offline → ao reconectar, o retry com a mesma Idempotency-Key cria **um** alerta | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 7.3 | Reconectar → REST ressincroniza; realtime reconecta; estado correto                 | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 7.4 | API reinicia com socket aberto → app reconecta sozinho                              | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |
| 7.5 | Access token expira (15 min) → refresh transparente; socket reconecta               | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED | NOT EXECUTED |

## 8. Sessões

| #   | Teste                                                                   | A            | iS           |
| --- | ----------------------------------------------------------------------- | ------------ | ------------ |
| 8.1 | Aparelho A revoga sessão de B → B perde API e socket → B volta ao login | NOT EXECUTED | NOT EXECUTED |
| 8.2 | Reuso de refresh (simulado) → sessão revogada; app pede login           | NOT EXECUTED | NOT EXECUTED |

## 9. Exclusão de conta

| #   | Teste                                                                              | A            | iS           |
| --- | ---------------------------------------------------------------------------------- | ------------ | ------------ |
| 9.1 | Fluxo completo: consequências → senha → confirmar → tela pública; login falha      | NOT EXECUTED | NOT EXECUTED |
| 9.2 | Bloqueio por propriedade → mensagem lista o grupo; transferir no grupo desbloqueia | NOT EXECUTED | NOT EXECUTED |
| 9.3 | Senha errada → volta à etapa da senha, sem sair                                    | NOT EXECUTED | NOT EXECUTED |
| 9.4 | SecureStore limpo: reabrir o app cai na tela pública, sem reconexão                | NOT EXECUTED | NOT EXECUTED |

## 10. Deep links

| #    | Teste                                                         | A            | iS           |
| ---- | ------------------------------------------------------------- | ------------ | ------------ |
| 10.1 | `safecircle://` para alerta/check-in/trajeto próprio → abre   | NOT EXECUTED | NOT EXECUTED |
| 10.2 | Id inválido → erro seguro, sem crash                          | NOT EXECUTED | NOT EXECUTED |
| 10.3 | Id de recurso de outro grupo → 404 na API → mensagem genérica | NOT EXECUTED | NOT EXECUTED |

## 11. Robustez

| #    | Teste                                                                                  | AF           | iF           |
| ---- | -------------------------------------------------------------------------------------- | ------------ | ------------ |
| 11.1 | 10+ ciclos foreground/background: um socket, um watcher, sem listeners duplicados      | NOT EXECUTED | NOT EXECUTED |
| 11.2 | Sessão prolongada (30 min) com localização ao vivo: sem crescimento anormal de memória | NOT EXECUTED | NOT EXECUTED |
| 11.3 | Bateria (qualitativo) durante 30 min de compartilhamento                               | NOT EXECUTED | NOT EXECUTED |
| 11.4 | Relógio do aparelho adiantado/atrasado 10 min: vencimento decidido pelo servidor       | NOT EXECUTED | NOT EXECUTED |
| 11.5 | Timezone diferente: horários exibidos no fuso local; `dueAt` correto                   | NOT EXECUTED | NOT EXECUTED |

## 12. Bundle e configuração

| #    | Teste                                                                                                                   | Resultado                                                                                                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 12.1 | Inspecionar bundle (`npx expo export`): sem JWT secret, DATABASE_URL, METRICS_TOKEN, EXPO_ACCESS_TOKEN, chaves privadas | NOT EXECUTED (build EAS não gerada; a inspeção estática do código-fonte mostra que só `EXPO_PUBLIC_*` é lido no app) |
| 12.2 | Release build sem `console.log` sensível; ErrorBoundary sem stack                                                       | NOT EXECUTED                                                                                                         |
| 12.3 | Android: cleartext desabilitado; `allowBackup=false`; permissões mínimas                                                | verificado em `app.json` (config) — teste em aparelho NOT EXECUTED                                                   |
| 12.4 | iOS: usage descriptions presentes; sem background modes                                                                 | verificado em `app.json` (config) — teste em aparelho NOT EXECUTED                                                   |

## 13. Acessibilidade e localização de idioma

| #    | Teste                                                     | A            | iS           |
| ---- | --------------------------------------------------------- | ------------ | ------------ |
| 13.1 | Botões com rótulo de acessibilidade (SOS, ações críticas) | NOT EXECUTED | NOT EXECUTED |
| 13.2 | Estado não depende só de cor (texto acompanha)            | NOT EXECUTED | NOT EXECUTED |
| 13.3 | Font scaling grande: telas críticas continuam usáveis     | NOT EXECUTED | NOT EXECUTED |
| 13.4 | UI inteira em pt-BR                                       | NOT EXECUTED | NOT EXECUTED |

## 14. Bugfix RC — trajeto vencido e Voltar do Android

Defeitos achados em validação real do APK. A correção tem cobertura
automatizada (API, E2E da API e testes de navegação/UI no Jest), mas o
comportamento final só se prova no aparelho, com um APK novo.

### JOURNEY-OVERDUE-ANDROID-01 — trajeto vence e fica "atrasado", nunca "chegou"

Pré-requisito: APK gerado a partir do commit da correção; API com o
scheduler ativo (produção/preview). Trajetos têm prazo mínimo de 10 minutos.

| Passo | Ação                                                                                       | Esperado                                                                                                                           | AF           |
| ----- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1     | Criar um trajeto curto (Personalizado, 10 min)                                             | Home: "Trajeto em andamento", "Chegada prevista: HH:mm", "Faltam X min"                                                            | NOT EXECUTED |
| 2     | Deixar o app **aberto na Home** até o horário previsto                                     | Ao zerar: some "Trajeto em andamento" e "Faltam…"; aparece "Horário de chegada atingido" / "Aguardando confirmação do servidor..." | NOT EXECUTED |
| 3     | Aguardar até ~1 min                                                                        | Muda para "Trajeto não confirmado", "O prazo esperado passou sem confirmação.", "Confirme quando estiver em segurança."            | NOT EXECUTED |
| 4     | Conferir que nada indica chegada                                                           | Nunca aparece "Chegada confirmada com segurança." sem o toque do usuário; outro membro recebe push "Trajeto não confirmado"        | NOT EXECUTED |
| 5     | Tocar "CHEGUEI EM SEGURANÇA"                                                               | Card volta para "INICIAR TRAJETO"; em "Ver trajeto"/grupo: "Chegada confirmada com segurança."                                     | NOT EXECUTED |
| 6     | Verificar ARRIVED pelo grupo (outro aparelho)                                              | Trajeto aparece como chegada confirmada                                                                                            | NOT EXECUTED |
| 7     | Repetir com o app **em segundo plano** no vencimento e voltar ao primeiro plano depois     | Ao voltar: "Trajeto não confirmado" em poucos segundos                                                                             | NOT EXECUTED |
| 8     | Repetir com o app **fechado** no vencimento e abrir depois                                 | Ao abrir: "Trajeto não confirmado" (sem passar por "em andamento")                                                                 | NOT EXECUTED |
| 9     | Repetir com o app aberto em **"Ver trajeto"** (detalhe) no vencimento                      | "Horário de chegada atingido" → "Chegada não confirmada"                                                                           | NOT EXECUTED |
| 10    | Repetir com o **modo avião** ligado no vencimento; desligar depois de ~2 min               | Sem rede fica no estado intermediário (nunca "chegou"); ao reconectar/voltar ao app, converge para "Trajeto não confirmado"        | NOT EXECUTED |
| 11    | Relógio do aparelho adiantado 5 min (manual, sem hora automática), criar trajeto de 10 min | Contador segue o servidor (Faltam ≈10 min, não 5); vencimento decidido pelo servidor                                               | NOT EXECUTED |

### ANDROID-BACK-01 — botão/gesto Voltar respeita a pilha de telas

| Passo | Ação                                                                            | Esperado                                                  | AF           |
| ----- | ------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------ |
| 1     | Home → "Alertas ativos" → Voltar (botão físico ou gesto)                        | Volta para a Home; o app não fecha                        | NOT EXECUTED |
| 2     | Home → "Meus grupos" → Voltar                                                   | Volta para a Home                                         | NOT EXECUTED |
| 3     | Home → "Meus grupos" → grupo → "Convidar pessoa" → Voltar, Voltar, Voltar       | Convidar → grupo → Meus grupos → Home, uma por vez        | NOT EXECUTED |
| 4     | Home → "Convites recebidos" → Voltar                                            | Volta para a Home                                         | NOT EXECUTED |
| 5     | Home → "Ver trajeto" → Voltar                                                   | Volta para a Home                                         | NOT EXECUTED |
| 6     | Home → "Ver check-in" (check-in ativo) → Voltar                                 | Volta para a Home                                         | NOT EXECUTED |
| 7     | Home → "Alertas ativos" → alerta → Voltar, Voltar                               | Detalhe → lista → Home, uma por vez                       | NOT EXECUTED |
| 8     | Home → "Excluir minha conta" → Voltar                                           | Volta para a Home (conta intacta)                         | NOT EXECUTED |
| 9     | Novo trajeto/check-in/grupo: criar → tela de detalhe → Voltar                   | Volta para a Home (o formulário já enviado não reaparece) | NOT EXECUTED |
| 10    | App fechado; tocar um push (trajeto atrasado / check-in vencido / SOS) → Voltar | Detalhe → Home; só o próximo Voltar sai do app            | NOT EXECUTED |
| 11    | Tela de Cadastro → Voltar                                                       | Volta para o Login                                        | NOT EXECUTED |
| 12    | Na **Home** (raiz) ou no **Login** → Voltar                                     | Somente aqui o Android pode sair do app                   | NOT EXECUTED |

Automação: `apps/mobile/src/screens/__tests__/AuthenticatedApp.androidBack.test.tsx`
(listener `hardwareBackPress`, sem aparelho) e o flow Maestro
`apps/mobile/e2e/android-back.yaml` (botão físico via `back`, exige build nativa).

## 15. Bugfix RC — check-in vencido

Mesmo padrão do §14: ao zerar, o app mostra o estado intermediário e consulta o
backend com backoff curto e limitado até o servidor confirmar OVERDUE. O
check-in **nunca** vira "seguro" sem o toque do dono.

### CHECKIN-OVERDUE-ANDROID-01 — check-in vence e fica "não confirmado", nunca "seguro"

Pré-requisito: APK gerado a partir do commit da correção; API com o scheduler
ativo (produção/preview); um segundo aparelho com outro membro do grupo.
Check-ins têm prazo mínimo de 5 minutos.

| Passo | Ação                                                                                        | Esperado                                                                                                                         | AF           |
| ----- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1     | Criar um check-in curto (Personalizado, 5 min)                                              | Home: "Check-in ativo", "Confirme até HH:mm", "Faltam X min"                                                                     | NOT EXECUTED |
| 2     | Deixar o app **aberto na Home** até o prazo                                                 | Ao zerar: some "Check-in ativo" e "Faltam…"; aparece "Prazo atingido" / "Prazo encerrado. Aguardando confirmação do servidor..." | NOT EXECUTED |
| 3     | Aguardar até ~1 min                                                                         | Muda para "Check-in não confirmado", "Seu check-in venceu sem confirmação.", "Confirme quando estiver em segurança."             | NOT EXECUTED |
| 4     | Conferir que nada indica segurança                                                          | Nunca aparece "Confirmou que está bem" sem o toque do dono; nenhum texto quebrado (ex.: "O prazo de venceu")                     | NOT EXECUTED |
| 5     | No outro aparelho (membro)                                                                  | Push "Check-in não confirmado"; "Ver check-in" mostra "O prazo de NOME venceu sem confirmação."                                  | NOT EXECUTED |
| 6     | No aparelho do dono, tocar "ESTOU BEM"                                                      | Card volta para "INICIAR CHECK-IN"; detalhe: "Confirmou que está bem"                                                            | NOT EXECUTED |
| 7     | Verificar SAFE pelo grupo (outro aparelho)                                                  | Check-in aparece como "Confirmou que está bem"                                                                                   | NOT EXECUTED |
| 8     | Repetir com o app **em segundo plano** no vencimento e voltar depois                        | Ao voltar: "Check-in não confirmado" em poucos segundos                                                                          | NOT EXECUTED |
| 9     | Repetir com o app **fechado** no vencimento e abrir depois                                  | Ao abrir: "Check-in não confirmado" (sem passar por "ativo")                                                                     | NOT EXECUTED |
| 10    | Repetir com o app aberto em **"Ver check-in"** (detalhe) no vencimento                      | "Prazo atingido" → "O prazo venceu sem confirmação"                                                                              | NOT EXECUTED |
| 11    | Repetir com o **modo avião** ligado no vencimento; desligar depois de ~2 min                | Sem rede fica no estado intermediário (nunca "seguro"); ao reconectar/voltar ao app, converge para "Check-in não confirmado"     | NOT EXECUTED |
| 12    | Relógio do aparelho adiantado 5 min (manual, sem hora automática), criar check-in de 10 min | Contador segue o servidor (Faltam ≈10 min, não 5); vencimento decidido pelo servidor                                             | NOT EXECUTED |

Automação: `CheckinsHomeSection.test.tsx`, `CheckinDetailsScreen.test.tsx`,
`i18n/__tests__/overdue-copy.test.ts` (mobile); `checkin-scheduler.test.ts`
(API) e `e2e/checkin.e2e.ts` (scheduler real).

## 16. Bugfix RC — localização ao vivo aparece na mesma tela

### LIVE-LOCATION-FIRST-RENDER-ANDROID-01 — 1ª posição sem sair e voltar

Pré-requisito: APK gerado a partir do commit da correção; um alerta ativo (ou
um trajeto com localização ao vivo ligada) criado pelo aparelho em teste.
Comportamento oficial (ADR 0015): o compartilhamento só começa com o app aberto
e por toque da pessoa; depois continua com a tela bloqueada ou em segundo
plano, com notificação fixa; fechar o app encerra.

| Passo | Ação                                                                  | Esperado                                                                                               | AF           |
| ----- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------ |
| 1     | Abrir a tela do alerta (seção "Localização ao vivo")                  | CTA "ATIVAR LOCALIZAÇÃO AO VIVO"                                                                       | NOT EXECUTED |
| 2     | Ativar e consentir ("Compartilhar"), aceitando a permissão            | "Ativa", "Obtendo localização…", mapa vazio (sem coordenada inventada); notificação fixa do SafeCircle | NOT EXECUTED |
| 3     | **Não sair da tela**                                                  | —                                                                                                      | NOT EXECUTED |
| 4     | Aguardar a primeira posição (normalmente poucos segundos ao ar livre) | O mapa aparece **na mesma tela**, com marcador; some "Obtendo localização…"                            | NOT EXECUTED |
| 5     | Conferir os dados                                                     | "Última atualização há X s" e "Precisão aproximada: N m" coerentes                                     | NOT EXECUTED |
| 6     | Tocar em centralizar no mapa                                          | Mapa volta à posição atual                                                                             | NOT EXECUTED |
| 7     | Parar ("PARAR" → "Sim, parar")                                        | CTA volta; notificação fixa some                                                                       | NOT EXECUTED |
| 8     | Ativar de novo                                                        | Volta a "Obtendo localização…" e o mapa aparece de novo sem sair da tela                               | NOT EXECUTED |
| 9     | Repetir com o **GPS desligado** no início                             | Após ~30 s: "Ainda sem posição do GPS…"; ao ligar o GPS, o mapa aparece sem sair da tela               | NOT EXECUTED |
| 10    | Repetir com a permissão **negada** e depois concedida (Configurações) | Negada: mensagem clara e nada "ativo"; concedida: passos 2–4 funcionam                                 | NOT EXECUTED |
| 11    | Com o compartilhamento ligado, bloquear a tela por 2 min e voltar     | No outro aparelho a posição avançou; na volta, a própria tela mostra a posição atual                   | NOT EXECUTED |
| 12    | Repetir os passos 1–5 na tela do **trajeto** (localização ligada)     | Mesmo comportamento                                                                                    | NOT EXECUTED |

Automação: `LiveLocationSection.test.tsx` ("primeira posição na mesma tela") e
`JourneyLiveLocationSection.test.tsx` (regressão RC).

## 17. Bugfix RC 2 — mapa nativo no 1º ponto, prazo de 10 min, modo avião

Pré-requisito: APK gerado a partir do commit desta correção (versionCode ≥ 3),
instalado como atualização sobre o versionCode 2.

### LIVE-LOCATION-FIRST-NATIVE-MAP-ANDROID-02 — Google Map aparece na mesma tela

| Passo | Ação                                               | Esperado                                                                | AF           |
| ----- | -------------------------------------------------- | ----------------------------------------------------------------------- | ------------ |
| 1     | Abrir um trajeto ativo (com localização permitida) | Seção "Localização" com CTA de ativar                                   | NOT EXECUTED |
| 2     | Ativar a localização ao vivo                       | "Ativa", "Obtendo localização…"                                         | NOT EXECUTED |
| 3     | **Não sair da tela**                               | —                                                                       | NOT EXECUTED |
| 4     | Aguardar a primeira posição                        | Some "Obtendo localização…"                                             | NOT EXECUTED |
| 5     | Conferir "Última atualização"                      | "agora" / poucos segundos                                               | NOT EXECUTED |
| 6     | Conferir "Precisão aproximada"                     | Valor em metros                                                         | NOT EXECUTED |
| 7     | Conferir o mapa                                    | Google Map desenhado (ruas/tiles) **na mesma tela**, nada de área vazia | NOT EXECUTED |
| 8     | Conferir o marcador                                | Marcador vermelho no ponto atual                                        | NOT EXECUTED |
| 9     | Conferir a centralização                           | Mapa centralizado no marcador, zoom de rua                              | NOT EXECUTED |
| 10    | Andar alguns metros e esperar novo ponto           | —                                                                       | NOT EXECUTED |
| 11    | Conferir a atualização                             | Marcador e câmera se movem, sem piscar/recriar o mapa                   | NOT EXECUTED |
| 12    | Parar ("PARAR" → "Sim, parar")                     | CTA volta                                                               | NOT EXECUTED |
| 13    | Ativar novamente                                   | "Obtendo localização…" de novo                                          | NOT EXECUTED |
| 14    | Aguardar o 1º ponto, sem navegar                   | Mapa, marcador e centralização aparecem na mesma tela                   | NOT EXECUTED |

### JOURNEY-CUSTOM-DURATION-ANDROID-01 — prazo personalizado

| Passo | Ação                                                   | Esperado                                                                  | AF           |
| ----- | ------------------------------------------------------ | ------------------------------------------------------------------------- | ------------ |
| 1     | Novo trajeto → "Personalizado" → `9`                   | "Informe um prazo entre 10 minutos e 24 horas."; botão desabilitado       | NOT EXECUTED |
| 2     | `10` → INICIAR → ler a confirmação por ~30 s → Iniciar | Trajeto criado (sem "Horário de chegada inválido")                        | NOT EXECUTED |
| 3     | Conferir o prazo do trajeto criado                     | ~10 **minutos** à frente (hora mostrada na confirmação = hora do trajeto) | NOT EXECUTED |
| 4     | Encerrar e criar com `11`                              | Aceito                                                                    | NOT EXECUTED |
| 5     | Encerrar e criar com `1440`                            | Aceito; prazo ~24 h à frente                                              | NOT EXECUTED |
| 6     | Novo trajeto com `1441`                                | Mensagem de prazo inválido; botão desabilitado                            | NOT EXECUTED |

### LIVE-LOCATION-OFFLINE-RECONNECT-ANDROID-01 — modo avião e reconexão

| Passo | Ação                                                        | Esperado                                                                                   | AF           |
| ----- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------ |
| 1     | Com compartilhamento ativo e online, ver o 1º ponto no mapa | Mapa + "Última atualização" recentes                                                       | NOT EXECUTED |
| 2     | Ligar o modo avião                                          | —                                                                                          | NOT EXECUTED |
| 3     | Aguardar ~10 s                                              | "Sem conexão. A última posição será enviada quando a rede voltar."                         | NOT EXECUTED |
| 4     | Andar / aguardar novas posições                             | Mapa fica no último ponto **confirmado**; "Última atualização" envelhece (não finge envio) | NOT EXECUTED |
| 5     | Desligar o modo avião                                       | Em poucos segundos o aviso some; volta "Ativa"                                             | NOT EXECUTED |
| 6     | Conferir a tela                                             | Marcador/câmera vão para a posição mais recente; "Última atualização" volta a "agora"      | NOT EXECUTED |
| 7     | Conferir no outro aparelho do grupo                         | Aparece só a posição atual, sem rajada de pontos antigos                                   | NOT EXECUTED |

Automação: `LiveLocationMap.native.test.tsx` (ciclo de vida do MapView),
`NewJourneyScreen.test.tsx` (prazo personalizado), `LiveLocationSection.test.tsx`
("modo avião → reconexão") e `LiveLocationUploader.test.ts`.

## 18. RC final — prazo pelo servidor (`durationMinutes`) e mapa nativo

Pré-requisito: API de produção com o commit desta correção (deploy Railway) e
APK de preview com versionCode ≥ 4, instalado como atualização sobre o v3.
Para diagnóstico do mapa: `adb logcat | grep "SafeCircle:map"` (só tamanho,
tempos e geração — nunca coordenadas).

### JOURNEY-DURATION-SERVER-ANDROID-01 — prazo do trajeto calculado pelo servidor

| Passo | Ação                                                   | Esperado                                                                  | AF           |
| ----- | ------------------------------------------------------ | ------------------------------------------------------------------------- | ------------ |
| 1     | Novo trajeto → "Personalizado" → `9`                   | Recusado no app: mensagem de prazo inválido; botão desabilitado           | NOT EXECUTED |
| 2     | `10` → INICIAR → ler a confirmação por ~60 s → Iniciar | Confirmação diz "até cerca de …" + "Horário estimado"; trajeto **criado** | NOT EXECUTED |
| 3     | Conferir o prazo do trajeto criado                     | ~10 min depois da criação (valor devolvido pela API)                      | NOT EXECUTED |
| 4     | Encerrar e criar com `11`                              | Criado                                                                    | NOT EXECUTED |
| 5     | Encerrar e criar com `1440`                            | Criado; prazo ~24 h à frente                                              | NOT EXECUTED |
| 6     | Novo trajeto com `1441`                                | Recusado no app; botão desabilitado                                       | NOT EXECUTED |

### CHECKIN-DURATION-SERVER-ANDROID-01 — prazo do check-in calculado pelo servidor

| Passo | Ação                                  | Esperado                                               | AF           |
| ----- | ------------------------------------- | ------------------------------------------------------ | ------------ |
| 1     | Novo check-in → "Personalizado" → `4` | Recusado no app; botão desabilitado                    | NOT EXECUTED |
| 2     | `5` → aguardar ~60 s na tela → criar  | "até cerca de …" + "Horário estimado"; check-in criado | NOT EXECUTED |
| 3     | Conferir o prazo                      | ~5 min depois da criação                               | NOT EXECUTED |
| 4     | Marcar "Estou bem" e criar com `6`    | Criado                                                 | NOT EXECUTED |
| 5     | Marcar "Estou bem" e criar com `1440` | Criado; prazo ~24 h à frente                           | NOT EXECUTED |
| 6     | Novo check-in com `1441`              | Recusado no app; botão desabilitado                    | NOT EXECUTED |

### LIVE-LOCATION-NATIVE-RENDER-ANDROID-03 — Google Map desenhado no 1º ponto

| Passo | Ação                                       | Esperado                                                                                                           | AF           |
| ----- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------ |
| 1     | Abrir um trajeto ativo                     | Seção "Localização" com CTA de ativar                                                                              | NOT EXECUTED |
| 2     | Ativar a localização ao vivo               | "Ativa", "Obtendo localização…"                                                                                    | NOT EXECUTED |
| 3     | **Não navegar**                            | —                                                                                                                  | NOT EXECUTED |
| 4     | Aguardar o 1º ponto (latest)               | Some "Obtendo localização…"                                                                                        | NOT EXECUTED |
| 5     | Conferir metadados                         | "Última atualização" recente e "Precisão aproximada"                                                               | NOT EXECUTED |
| 6     | Conferir o mapa                            | Tiles do Google desenhados em até ~16 s; se não: cartão "Não foi possível carregar o mapa." (nunca área em branco) | NOT EXECUTED |
| 7     | Conferir o marcador                        | Marcador no ponto atual, mapa centralizado                                                                         | NOT EXECUTED |
| 8     | Parar ("PARAR" → "Sim, parar")             | CTA volta                                                                                                          | NOT EXECUTED |
| 9     | Ativar novamente                           | "Obtendo localização…"                                                                                             | NOT EXECUTED |
| 10    | Repetir 4–7 sem navegar                    | Mapa e marcador na mesma tela                                                                                      | NOT EXECUTED |
| 11    | Bloquear e desbloquear a tela              | Mapa continua desenhado; sem tela em branco                                                                        | NOT EXECUTED |
| 12    | Modo avião → aguardar → desligar → repetir | Mapa desenhado ou fallback com "Tentar novamente" que recupera ao voltar a rede                                    | NOT EXECUTED |

Se o passo 6 falhar, anexar as linhas `[SafeCircle:map]` do logcat
(`map_layout`, `map_mounted`, `map_ready`, `map_loaded`, `map_remount`,
`map_fallback`): elas dizem se o contêiner teve tamanho, se o GoogleMap ficou
pronto e se os tiles chegaram a desenhar.

Automação: `LiveLocationMap.native.test.tsx` (layout zero, pronto sem tiles,
remontagem única, fallback, retry, instrumentação sem coordenadas),
`journeys.test.ts` / `checkins.test.ts` (limites e prazo exato),
`journey.e2e.ts` / `checkin.e2e.ts`, `NewJourneyScreen.test.tsx`,
`NewCheckinScreen.test.tsx`.

## 19. Locais Seguros v1 (ADR 0017)

Pré-requisito: API com a migration `0011_safe_places` (deploy **não**
autorizado nesta entrega) e um APK gerado a partir deste PR. Dois aparelhos:
**A** (Felipe, dono do trajeto) e **B** (membro do mesmo grupo). Usar contas de
teste, nunca a conta real.

### SAFE-PLACES-CRUD-ANDROID-01 — cadastro, edição e exclusão

| Passo | Ação                                                              | Esperado                                                                                  | AF           |
| ----- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------ |
| 1     | A: Home → "Locais Seguros"                                        | Estado vazio "Nenhum Local Seguro cadastrado." + nota de privacidade                      | NOT EXECUTED |
| 2     | ADICIONAR → "USAR LOCALIZAÇÃO ATUAL"                              | Pedido de permissão **só "durante o uso"**; "Ponto escolhido no mapa."; mapa centraliza   | NOT EXECUTED |
| 3     | Conferir o mapa                                                   | Marcador + círculo de 150 m (padrão); nenhuma coordenada em texto                         | NOT EXECUTED |
| 4     | Tocar em outro ponto do mapa                                      | Marcador e círculo mudam para o toque                                                     | NOT EXECUTED |
| 5     | Raio 500 m; depois "Personalizado" `1001`                         | Círculo maior; `1001` recusado ("entre 50 e 1000"), SALVAR desabilitado                   | NOT EXECUTED |
| 6     | Nome "Casa", raio 150 m → SALVAR                                  | Volta à lista: "Casa" / "Raio: 150 m"                                                     | NOT EXECUTED |
| 7     | Editar "Casa" → mudar raio para 250 m → SALVAR                    | Lista mostra "Raio: 250 m"                                                                | NOT EXECUTED |
| 8     | Excluir um local (com confirmação)                                | "Local Seguro excluído."; some da lista                                                   | NOT EXECUTED |
| 9     | Negar a permissão de localização e tocar "USAR LOCALIZAÇÃO ATUAL" | Mensagem honesta; tocar no mapa continua funcionando                                      | NOT EXECUTED |
| 10    | Configurações do Android → permissões do app                      | Localização "Permitir só durante o uso"; **sem** opção "o tempo todo" solicitada pelo app | NOT EXECUTED |

### SAFE-PLACES-JOURNEY-ANDROID-01 — destino Local Seguro e entrada na área

| Passo | Ação                                                          | Esperado                                                                                                      | AF           |
| ----- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------ |
| 1     | A: cadastrar "Casa" (150 m) a ~1 km da posição atual          | Salvo                                                                                                         | NOT EXECUTED |
| 2     | A: Novo trajeto → Destino "Local Seguro" → "Casa · 150 m"     | Aviso de que a chegada só é confirmada pelo botão; sem localização, aviso para ligar o compartilhamento       | NOT EXECUTED |
| 3     | Ligar "Compartilhar localização" → INICIAR                    | Confirmação com "Destino: Casa" e "Área de chegada: 150 m"                                                    | NOT EXECUTED |
| 4     | A e B: abrir o trajeto                                        | "Destino: Casa", "Área de chegada: 150 m"; B não vê coordenadas do destino                                    | NOT EXECUTED |
| 5     | A: ativar a localização ao vivo e caminhar até dentro do raio | —                                                                                                             | NOT EXECUTED |
| 6     | B: notificação                                                | Uma única push "Chegou perto do destino" / "Felipe entrou na área de Casa." — sem endereço, sem coordenadas   | NOT EXECUTED |
| 7     | B: tela do trajeto                                            | "Felipe entrou na área do destino. A confirmação de segurança ainda está pendente."; status segue "A caminho" | NOT EXECUTED |
| 8     | A: tela do trajeto                                            | "Você entrou na área do destino. Confirme quando estiver em segurança."; CHEGUEI EM SEGURANÇA disponível      | NOT EXECUTED |
| 9     | A: sair e entrar de novo no raio                              | **Nenhuma** push nova                                                                                         | NOT EXECUTED |
| 10    | A: CHEGUEI EM SEGURANÇA                                       | ARRIVED; B recebe a atualização normal de chegada                                                             | NOT EXECUTED |
| 11    | Excluir "Casa" e abrir o trajeto antigo                       | Trajeto continua mostrando "Destino: Casa"                                                                    | NOT EXECUTED |
| 12    | Fora de trajeto, ir para dentro do raio de "Casa"             | **Nada** acontece: nenhuma push, nenhuma leitura de localização                                               | NOT EXECUTED |

Automação: `apps/api/tests/safe-places.test.ts`, `apps/api/e2e/safe-places.e2e.ts`,
`SafePlacesScreen.test.tsx`, `SafePlaceFormScreen.test.tsx`,
`NewJourneyScreen.test.tsx`, `JourneyDetailsScreen.test.tsx`,
`journey-area-notification.test.ts`, `NotificationsProvider.test.tsx`.

## 20. SOS discreto v1 (ADR 0018)

Pré-requisito: API com a migration `0012_discreet_sos` (deploy **não**
autorizado nesta entrega) e um build gerado a partir deste PR. Dois aparelhos:
**A** (quem pede ajuda) e **B** (membro do mesmo grupo, com notificações
ativadas). Usar contas de teste, nunca a conta real. "Discreto" significa menos
elementos visuais em **A**. **B** deve ver uma emergência normal.

### DISCREET-SOS-ANDROID-01 — configurar, treinar, cancelar e acionar

| Passo | Ação                                             | Esperado                                                                                                                      | AF           |
| ----- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1     | Instalar o build em A e B                        | Abre normalmente                                                                                                              | NOT EXECUTED |
| 2     | Login em A e B (mesmo grupo)                     | Home de A **sem** "Acesso rápido" (recurso desligado por padrão)                                                              | NOT EXECUTED |
| 3     | A: Home → "SOS discreto" → ler → ATIVAR          | Explicação com os 3 itens; "Status: Ativado"; nada é enviado                                                                  | NOT EXECUTED |
| 4     | A: "TESTAR ACIONAMENTO" → segurar ~2 s e esperar | "Enviando..." + Cancelar; depois "Teste concluído. Nada foi enviado."                                                         | NOT EXECUTED |
| 5     | B: conferir                                      | **Nenhum** push, nenhum alerta em "Alertas ativos"                                                                            | NOT EXECUTED |
| 6     | A: voltar à Home; segurar "Acesso rápido" ~2 s   | "Enviando..." pequeno + Cancelar; sem tela vermelha                                                                           | NOT EXECUTED |
| 7     | A: tocar Cancelar durante a contagem             | "Envio cancelado."; B sem push; "Alertas ativos" vazio em B                                                                   | NOT EXECUTED |
| 8     | A: repetir o gesto e deixar a contagem terminar  | "Solicitação enviada." só depois da resposta; A continua na Home, com o cartão neutro "Solicitação enviada." / "Ver detalhes" | NOT EXECUTED |
| 9     | B: notificação                                   | Push "Alerta de emergência", **igual** ao SOS normal; sem "discreto", nome ou endereço na tela bloqueada                      | NOT EXECUTED |
| 10    | B: tocar na notificação                          | "🚨 Alerta ativo" com localização "Disponível"/"Não disponível"; **sem** menção a modo discreto                               | NOT EXECUTED |
| 11    | A: conferir a tela                               | Nenhuma navegação automática para a tela de alerta; nada vermelho novo                                                        | NOT EXECUTED |
| 12    | A: "Ver detalhes"                                | Detalhes com "Acionado em modo discreto"; ESTOU EM SEGURANÇA e CANCELAR ALERTA disponíveis                                    | NOT EXECUTED |
| 13    | B: ESTOU INDO AJUDAR                             | A vê a resposta em "Respostas do grupo"                                                                                       | NOT EXECUTED |
| 14    | A: ligar a localização ao vivo nos detalhes      | Pede confirmação; **notificação fixa do Android aparece**; B vê o mapa                                                        | NOT EXECUTED |
| 15    | A: ESTOU EM SEGURANÇA                            | Alerta RESOLVED em A e B; a notificação fixa some                                                                             | NOT EXECUTED |
| 16    | A: "Alertas ativos" / exportação de dados        | Lista vazia após resolver; o export mostra o alerta com `activationMode: DISCREET`                                            | NOT EXECUTED |
| 17    | TalkBack ligado em A: focar "Acesso rápido"      | Lê "SOS discreto" e a dica de dois segundos; tocar duas vezes e segurar aciona; "Enviando..." é anunciado                     | NOT EXECUTED |
| 18    | Fonte do sistema no máximo                       | Textos da área e do cartão sem corte; Cancelar continua tocável                                                               | NOT EXECUTED |

### DISCREET-SOS-ANDROID-02 — offline sem sucesso falso e retry único

| Passo | Ação                                                    | Esperado                                                                                | AF           |
| ----- | ------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------ |
| 1     | A: SOS discreto ativado, sem alerta ativo; modo avião   | —                                                                                       | NOT EXECUTED |
| 2     | A: segurar "Acesso rápido" e deixar a contagem terminar | "Não foi possível enviar. Verifique a conexão e tente novamente." + "Tentar novamente"  | NOT EXECUTED |
| 3     | A: conferir                                             | **Nenhum** "Solicitação enviada."; nenhum cartão neutro                                 | NOT EXECUTED |
| 4     | Desligar o modo avião; A: "Tentar novamente"            | "Solicitação enviada."                                                                  | NOT EXECUTED |
| 5     | B: "Alertas ativos"                                     | **Exatamente um** alerta de A, mesmo que a 1ª tentativa tenha chegado ao servidor       | NOT EXECUTED |
| 6     | A: com o alerta ativo, olhar a Home                     | Cartão neutro no lugar do SOS e do "Acesso rápido"; não há como abrir um segundo alerta | NOT EXECUTED |
| 7     | A: encerrar o alerta                                    | Volta a área "Acesso rápido"                                                            | NOT EXECUTED |

Automação: `apps/api/tests/discreet-sos.test.ts`,
`apps/api/e2e/discreet-sos.e2e.ts` (`DISCREET-SOS-E2E-01/02`),
`DiscreetSosTrigger.test.tsx`, `AuthenticatedHomeScreen.discreet.test.tsx`,
`DiscreetSosSettingsScreen.test.tsx`.

## 21. Escalonamento automático de SOS v1 (ADR 0019)

Pré-requisitos (cada um exige autorização própria): API com a migration
`0013_sos_escalation` e `SOS_ESCALATION_ENABLED=true` num ambiente **de teste**,
e um build gerado a partir deste PR. Dois aparelhos: **A** (quem pede ajuda) e
**B** (membro, notificações ativadas). Usar **só contas e grupos de teste**,
identificados antes pelos participantes. **Nunca** testar contra um grupo real
de emergência. Cronômetro externo para conferir os prazos (tolerância: até
~10 s, pela varredura e pela entrega).

### SOS-ESCALATION-ANDROID-01 — três reforços sem confirmação

| Passo | Ação                                          | Esperado                                                                                               | AF           |
| ----- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------ |
| 1     | A: acionar SOS; B: **não** abrir o app        | B recebe o push original                                                                               | NOT EXECUTED |
| 2     | Aguardar ~30 s                                | B: "Alerta de segurança pendente" / "Uma solicitação de ajuda do seu grupo ainda aguarda confirmação." | NOT EXECUTED |
| 3     | Aguardar ~60 s                                | B: "SOS aguardando resposta"                                                                           | NOT EXECUTED |
| 4     | Aguardar ~120 s                               | B: "SOS ainda ativo"; depois disso, **nenhum** novo reforço                                            | NOT EXECUTED |
| 5     | B: tocar no último reforço                    | Abre os detalhes do **mesmo** alerta                                                                   | NOT EXECUTED |
| 6     | B: "Alertas ativos"                           | **Um** alerta de A; nenhum alerta novo criado                                                          | NOT EXECUTED |
| 7     | A ou B: detalhes → "Acompanhamento do alerta" | "3 reforços de notificação solicitados", horário do último e o aviso de que não garante entrega        | NOT EXECUTED |
| 8     | Conferir as notificações                      | Sem nome, endereço, coordenadas ou "discreto"                                                          | NOT EXECUTED |
| 9     | A: ESTOU EM SEGURANÇA                         | Alerta encerrado; "Alerta encerrado. Reforços automáticos interrompidos."                              | NOT EXECUTED |

### SOS-ESCALATION-ANDROID-02 — confirmar após o 1º reforço

| Passo | Ação                                           | Esperado                                                             | AF           |
| ----- | ---------------------------------------------- | -------------------------------------------------------------------- | ------------ |
| 1     | A: acionar SOS                                 | —                                                                    | NOT EXECUTED |
| 2     | Aguardar o 1º reforço (~30 s)                  | B recebe "Alerta de segurança pendente"                              | NOT EXECUTED |
| 3     | B: abrir o alerta, **sem** tocar em botões     | Lista mostra "Abriu o alerta"; VI O ALERTA **não** aparece escolhido | NOT EXECUTED |
| 4     | B: tocar em ESTOU INDO AJUDAR (ou VI O ALERTA) | A vê "Confirmação recebida de <B> às <hora>."                        | NOT EXECUTED |
| 5     | Aguardar até ~3 min                            | B **não** recebe o 2º nem o 3º reforço                               | NOT EXECUTED |

### SOS-ESCALATION-ANDROID-03 — SOS discreto com o aparelho solicitante desconectado

| Passo | Ação                                                  | Esperado                                                                      | AF           |
| ----- | ----------------------------------------------------- | ----------------------------------------------------------------------------- | ------------ |
| 1     | A: SOS discreto ativado; acionar pelo "Acesso rápido" | "Solicitação enviada." só depois da resposta do servidor                      | NOT EXECUTED |
| 2     | A: ligar o modo avião logo depois                     | —                                                                             | NOT EXECUTED |
| 3     | B: aguardar 30, 60 e 120 s                            | Os três reforços chegam: o servidor continua sem o aparelho de A              | NOT EXECUTED |
| 4     | B: conferir textos e detalhes                         | Nada revela o modo discreto                                                   | NOT EXECUTED |
| 5     | A: desligar o modo avião e abrir o app                | Home neutra (cartão "Solicitação…"); nenhuma tela de emergência abriu sozinha | NOT EXECUTED |

### SOS-ESCALATION-ANDROID-04 — cancelar ou resolver antes do próximo reforço

| Passo | Ação                                              | Esperado                                          | AF           |
| ----- | ------------------------------------------------- | ------------------------------------------------- | ------------ |
| 1     | A: acionar SOS; antes de 30 s, CANCELAR ALERTA    | B não recebe reforço nenhum                       | NOT EXECUTED |
| 2     | A: acionar outro SOS; após o 1º reforço, resolver | B recebe só o 1º reforço; nenhum outro até ~3 min | NOT EXECUTED |

### SOS-ESCALATION-ANDROID-05 — reforço não entregue com falha de banco (issue #62)

Pré-requisito adicional: acesso do operador ao banco **do ambiente de teste**
(nunca produção) para a simulação do runbook §16.6. B fica com o app **aberto**
nos detalhes do alerta durante todo o roteiro e **não** recarrega a tela.

| Passo | Ação                                                                      | Esperado                                                                              | AF           |
| ----- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------ |
| 1     | Operador: criar a trigger de falha (runbook §16.6, passo 1)               | —                                                                                     | NOT EXECUTED |
| 2     | A: acionar SOS; B: abrir os detalhes do alerta                            | —                                                                                     | NOT EXECUTED |
| 3     | Operador: após o 1º reforço ser enfileirado, fazê-lo expirar (passo 2)    | Log `outbox_finalize_undelivered_failed`; B continua vendo "na fila de envio"         | NOT EXECUTED |
| 4     | Operador: remover a trigger (passo 3)                                     | —                                                                                     | NOT EXECUTED |
| 5     | B: aguardar até ~2 min, **sem** tocar na tela                             | A tela sai de "na fila de envio" para "Aguardando confirmação de um membro do grupo." | NOT EXECUTED |
| 6     | B: conferir as notificações                                               | **Nenhum** push novo do 1º reforço (nada é reenviado)                                 | NOT EXECUTED |
| 7     | Repetir 1–5 com `SOS_ESCALATION_ENABLED=false` aplicado depois do passo 3 | A tela também se atualiza: a regularização independe da flag                          | NOT EXECUTED |
| 8     | Repetir 2–5 com o app 0.1.0 (6) em B                                      | Mesmo resultado (evento de realtime já existente)                                     | NOT EXECUTED |

Automação: `apps/api/tests/sos-escalation.test.ts` (relógio simulado),
`apps/api/e2e/sos-escalation.e2e.ts` (processo real, prazos de 2/4/6 s, reinício
da API), `apps/api/tests/sos-escalation-reconciliation.test.ts` e
`apps/api/e2e/sos-escalation-reconciliation.e2e.ts` (issue #62),
`AlertDetailsScreen.escalation.test.tsx`. Acompanhamento: issue #61.

## 22. Status de bateria e conectividade v1 (ADR 0020)

Pré-requisitos (cada um exige autorização própria): API com a migration
`0014_activity_device_status` e `ACTIVITY_DEVICE_STATUS_ENABLED=true` num
ambiente **de teste**, e um build gerado a partir deste PR. Dois aparelhos:
**A** (quem compartilha) e **B** (membro do grupo). Só contas e grupos de
teste. Em **A**, ligar "Bateria e conexão" na Home antes de começar. Anotar o
nível real da bateria de A no início de cada roteiro.

### DEVICE-STATUS-ANDROID-01 — SOS convencional, dois aparelhos

| Passo | Ação                             | Esperado                                                                                | AF           |
| ----- | -------------------------------- | --------------------------------------------------------------------------------------- | ------------ |
| 1     | A: acionar SOS (segurar o botão) | Tela do alerta abre sem atraso perceptível em relação ao SOS sem o recurso              | NOT EXECUTED |
| 2     | B: abrir o alerta                | "Bateria e conexão": percentual igual ao de A (±1%), barra, "Última comunicação há N s" | NOT EXECUTED |
| 3     | A: ligar o carregador            | Em até ~30 s B vê "⚡ Carregando"                                                       | NOT EXECUTED |
| 4     | A: deixar o app aberto 2 min     | Em B, "há N segundos" volta a zerar a cada ~30 s                                        | NOT EXECUTED |
| 5     | A: ESTOU EM SEGURANÇA            | B vê "Compartilhamento de bateria encerrado."                                           | NOT EXECUTED |

### DEVICE-STATUS-ANDROID-02 — SOS discreto

| Passo | Ação                                          | Esperado                                                                | AF           |
| ----- | --------------------------------------------- | ----------------------------------------------------------------------- | ------------ |
| 1     | A: SOS discreto e "Bateria e conexão" ligados | —                                                                       | NOT EXECUTED |
| 2     | A: acionar pelo "Acesso rápido"               | Mesmo gesto e mesma contagem; nenhuma tela, diálogo ou pergunta nova    | NOT EXECUTED |
| 3     | A: conferir a Home                            | Cartão neutro igual ao de antes; nada sobre bateria ou compartilhamento | NOT EXECUTED |
| 4     | B: abrir o alerta                             | Bateria e última comunicação visíveis; nada indica o modo discreto      | NOT EXECUTED |
| 5     | A: testar o gesto em "SOS discreto" (treino)  | "Nada foi enviado."; nenhum alerta novo e nenhuma bateria aparece em B  | NOT EXECUTED |

### DEVICE-STATUS-ANDROID-03 — Trajeto Seguro

| Passo | Ação                                                                               | Esperado                                                                            | AF           |
| ----- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------ |
| 1     | A: iniciar trajeto (com localização ao vivo)                                       | B vê bateria, "Última comunicação há N s" e "Última localização registrada"         | NOT EXECUTED |
| 2     | A: deixar vencer (OVERDUE)                                                         | Bateria continua atualizando                                                        | NOT EXECUTED |
| 3     | A: CHEGUEI EM SEGURANÇA                                                            | B vê "Compartilhamento de bateria encerrado."                                       | NOT EXECUTED |
| 4     | A: novo trajeto **sem** "Bateria e conexão", com localização ao vivo; andar 3 min  | Em B, "Última localização registrada às HH:MM" avança com as posições, sem bateria  | NOT EXECUTED |
| 5     | Repetir o passo 4 num SOS de teste                                                 | Mesmo resultado no alerta                                                           | NOT EXECUTED |
| 6     | A: com "Bateria e conexão" ligado, iniciar trajeto e PARAR na hora; aguardar 2 min | Continua parado; B vê "Compartilhamento de bateria encerrado." e nada volta sozinho | NOT EXECUTED |

### DEVICE-STATUS-ANDROID-04 — sem Wi-Fi e sem dados móveis

| Passo | Ação                                     | Esperado                                                                                    | AF           |
| ----- | ---------------------------------------- | ------------------------------------------------------------------------------------------- | ------------ |
| 1     | A: SOS ativo e compartilhando; B na tela | Estado recente                                                                              | NOT EXECUTED |
| 2     | A: desligar Wi-Fi e dados móveis         | Em B, após ~2 min, "Sem atualização recente." e "Última bateria informada: N%"              | NOT EXECUTED |
| 3     | B: conferir os textos                    | Nunca "OFFLINE", "desligado" ou "bateria acabou"; aparece a explicação das causas possíveis | NOT EXECUTED |

### DEVICE-STATUS-ANDROID-05 — restabelecer a conexão

| Passo | Ação                                | Esperado                                                                         | AF           |
| ----- | ----------------------------------- | -------------------------------------------------------------------------------- | ------------ |
| 1     | A: religar a rede depois de ≥ 3 min | B volta ao estado recente com o nível **atual** de A                             | NOT EXECUTED |
| 2     | Operador: conferir as métricas      | Uma amostra na reconexão, sem rajada (`device_status_updates_total` sobe 1 ou 2) | NOT EXECUTED |

### DEVICE-STATUS-ANDROID-06 — tela bloqueada, app minimizado e fechado

Registrar o comportamento **real** de cada linha, com fabricante, versão do
Android e se a economia de bateria estava ligada.

| Passo | Situação de A                                             | Esperado (ADR 0020 §8)                                                                             | Observado | AF           |
| ----- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------- | ------------ |
| 1     | Tela bloqueada **com** localização ao vivo, andando       | Continua atualizando (ritmo do GPS, ≥ 30 s)                                                        |           | NOT EXECUTED |
| 2     | Tela bloqueada **com** localização ao vivo, parado        | Pode espaçar; anotar quando B vê "Sem atualização"                                                 |           | NOT EXECUTED |
| 3     | Tela bloqueada **sem** localização ao vivo                | Para; B vê "Sem atualização recente" em ~2 min                                                     |           | NOT EXECUTED |
| 4     | App minimizado (outro app em uso)                         | Igual às linhas 1 a 3, conforme a localização ao vivo                                              |           | NOT EXECUTED |
| 5     | App fechado (removido dos recentes)                       | Para; o serviço de localização também encerra (ADR 0015)                                           |           | NOT EXECUTED |
| 6     | Voltar ao app em cada caso                                | Amostra nova imediata; B volta ao estado recente                                                   |           | NOT EXECUTED |
| 7     | Compartilhando, fechar o app; reabrir e abrir a atividade | Retoma sozinho **uma vez** (preferência ligada, sem revogação pendente); B volta ao estado recente |           | NOT EXECUTED |

### DEVICE-STATUS-ANDROID-07 — revogar ou encerrar

| Passo | Ação                                                                                                               | Esperado                                                                                    | AF           |
| ----- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------ |
| 1     | A: PARAR DE COMPARTILHAR BATERIA                                                                                   | B vê "Compartilhamento de bateria encerrado." em segundos; a amostra some                   | NOT EXECUTED |
| 2     | A: COMPARTILHAR de novo e, depois, encerrar o alerta                                                               | Mesmo resultado                                                                             | NOT EXECUTED |
| 3     | A: em modo avião, PARAR; depois religar a rede                                                                     | Coleta para na hora; ao reconectar, B vê "encerrado"                                        | NOT EXECUTED |
| 4     | A: desligar "Bateria e conexão" na Home com SOS ativo                                                              | O compartilhamento para                                                                     | NOT EXECUTED |
| 5     | A: sair da conta com SOS ativo                                                                                     | B vê "encerrado"                                                                            | NOT EXECUTED |
| 6     | A: modo avião; PARAR; **fechar o app** (remover dos recentes) e **reiniciar o celular**; abrir o app ainda offline | A mostra "Este celular parou de enviar…"; nenhuma retomada sozinha                          | NOT EXECUTED |
| 7     | A: religar a rede e abrir o app                                                                                    | B vê "encerrado" sem nenhuma ação extra de A                                                | NOT EXECUTED |
| 8     | A: offline, desligar "Bateria e conexão"; fechar o app; entrar com **outra conta** e reconectar                    | Nada da conta anterior é enviado; voltar à conta original e reconectar confirma a revogação | NOT EXECUTED |
| 9     | A: offline, parar em **3 atividades** diferentes (SOS e trajetos de teste); fechar o app; reiniciar; reconectar    | B vê "encerrado" nas três; nenhuma retomada sozinha                                         | NOT EXECUTED |

### DEVICE-STATUS-ANDROID-08 — consumo de bateria

Duas sessões de 30 min no mesmo aparelho A, nas mesmas condições (brilho, rede,
carga inicial ≥ 80%, sem carregador, mesmo trajeto ou parado): (a) SOS com
localização ao vivo **sem** "Bateria e conexão"; (b) igual, **com**.

| Medida                                 | (a) sem | (b) com | Diferença | AF           |
| -------------------------------------- | ------- | ------- | --------- | ------------ |
| % de bateria gasto em 30 min           |         |         |           | NOT EXECUTED |
| Uso de bateria do SafeCircle (Config.) |         |         |           | NOT EXECUTED |
| Dados móveis do SafeCircle             |         |         |           | NOT EXECUTED |

Critério: diferença dentro do ruído de medição (esperado ≤ 1 ponto percentual
em 30 min; cerca de 60 requisições pequenas a mais).

Automação: `apps/api/tests/device-status.test.ts` (relógio simulado),
`apps/api/e2e/device-status.e2e.ts` (processo real), testes do app em
`src/device-status/__tests__`, `DeviceStatusSection.test.tsx` e
`DeviceStatus.integration.test.tsx`.

## 23. Trajeto Seguro Multigrupos v1 (ADR 0021)

Pré-requisitos, cada um com autorização própria:

- uma API de **homologação** com a migration `0015_multi_group_journeys` e
  `MULTI_GROUP_JOURNEYS_ENABLED=true`;
- um build gerado a partir deste PR;
- só contas e grupos de teste.

Aparelhos:

- **A**: dona do trajeto, **membro** (não dona) de "Família" e "Trabalho";
- **B**: só em "Família", da qual é dona;
- **C**: só em "Trabalho", do qual é dono;
- **D**: nos dois grupos;
- **E**: externo, opcional.

Quando houver menos aparelhos, as contas B, C e D podem ser alternadas num mesmo
aparelho, saindo e entrando entre os passos. Notificações ativas em B, C e D.

### MULTI-GROUP-JOURNEY-ANDROID-01 — dois grupos, um trajeto

| Passo | Ação                                                                 | Esperado                                                                                | AF           |
| ----- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------ |
| 1     | A: Novo trajeto                                                      | Grupos aparecem como caixas de seleção; "Família" já marcada; dica "um ou mais grupos"  | NOT EXECUTED |
| 2     | A: marcar "Trabalho"; Local Seguro; 30 min; compartilhar localização | Texto "Os membros dos grupos escolhidos poderão acompanhar…"                            | NOT EXECUTED |
| 3     | A: INICIAR TRAJETO                                                   | Confirmação mostra "Grupos: Família, Trabalho" e "Os grupos escolhidos serão avisados…" | NOT EXECUTED |
| 4     | A: Iniciar                                                           | Um único trajeto; detalhe mostra "Grupos: Família, Trabalho" e "Compartilhado com"      | NOT EXECUTED |
| 5     | B, C, D: abrir o trajeto                                             | B vê só "Família"; C só "Trabalho"; D os dois; posição de A visível para os três        | NOT EXECUTED |
| 6     | E: tentar abrir pelo link ou notificação de outra conta              | "não está disponível para você"                                                         | NOT EXECUTED |

### MULTI-GROUP-JOURNEY-ANDROID-02 — atraso e entrada na área

| Passo | Ação                                         | Esperado                                                                       | AF           |
| ----- | -------------------------------------------- | ------------------------------------------------------------------------------ | ------------ |
| 1     | A: deixar o prazo vencer (trajeto de 10 min) | B, C e D recebem **uma** notificação "Trajeto não confirmado" cada (D, uma só) | NOT EXECUTED |
| 2     | A: entrar na área do Local Seguro            | B, C e D recebem **um** aviso "Chegou perto do destino" cada                   | NOT EXECUTED |
| 3     | Tela bloqueada de B, C e D                   | Nenhum nome de grupo na notificação                                            | NOT EXECUTED |
| 4     | A: CHEGUEI EM SEGURANÇA                      | Encerrado para todos; GPS de A para (ícone de localização some)                | NOT EXECUTED |

### MULTI-GROUP-JOURNEY-ANDROID-03 — parar de compartilhar com um grupo

| Passo | Ação                                             | Esperado                                                            | AF           |
| ----- | ------------------------------------------------ | ------------------------------------------------------------------- | ------------ |
| 1     | A: novo trajeto com os dois grupos e localização | —                                                                   | NOT EXECUTED |
| 2     | A: "Parar de compartilhar com Trabalho"          | Confirmação explica que Trabalho deixa de ver e os outros continuam | NOT EXECUTED |
| 3     | A: Sim, parar                                    | "O trajeto não é mais compartilhado com Trabalho."; sobra "Família" | NOT EXECUTED |
| 4     | C com o trajeto aberto                           | Em segundos: "não está disponível para você"; posição some          | NOT EXECUTED |
| 5     | B e D                                            | Seguem vendo trajeto e posição; D vê só "Família"                   | NOT EXECUTED |
| 6     | A: tentar tirar "Família"                        | Não há botão; aviso "Este é o último grupo… cancele o trajeto"      | NOT EXECUTED |
| 7     | A: CANCELAR TRAJETO                              | Encerrado para B e D; GPS de A para                                 | NOT EXECUTED |

### MULTI-GROUP-JOURNEY-ANDROID-04 — saída, expulsão e último grupo

| Passo | Ação                                                              | Esperado                                                                                                               | AF           |
| ----- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1     | A: trajeto com os dois grupos; A sai de "Trabalho"                | Trajeto segue em "Família"; C perde o acesso                                                                           | NOT EXECUTED |
| 2     | B (dona de "Família") remove A                                    | Trajeto de A encerrado; A vê "encerrado porque não está mais compartilhado com nenhum grupo"; GPS e bateria de A param | NOT EXECUTED |
| 3     | B                                                                 | Trajeto some ("não está disponível para você")                                                                         | NOT EXECUTED |
| 4     | D sai de um dos grupos de um novo trajeto de A com os dois grupos | D continua vendo pelo outro grupo                                                                                      | NOT EXECUTED |

### MULTI-GROUP-JOURNEY-ANDROID-05 — bateria e consentimento

| Passo | Ação                                                    | Esperado                                                                   | AF           |
| ----- | ------------------------------------------------------- | -------------------------------------------------------------------------- | ------------ |
| 1     | A: "Bateria e conexão" ligado; trajeto com **um** grupo | Compartilhamento começa sozinho, como antes                                | NOT EXECUTED |
| 2     | A: trajeto com **dois** grupos                          | **Não** começa sozinho; a tela oferece "…com os grupos Família, Trabalho…" | NOT EXECUTED |
| 3     | A: COMPARTILHAR BATERIA E CONEXÃO                       | "Os grupos Família, Trabalho estão vendo…"; B, C e D veem a bateria        | NOT EXECUTED |
| 4     | A: parar de compartilhar com "Trabalho"                 | C não vê mais nada; B e D seguem vendo a bateria                           | NOT EXECUTED |

### MULTI-GROUP-JOURNEY-ANDROID-06 — offline, reconexão e troca de conta

| Passo | Ação                                                                         | Esperado                                                                       | AF           |
| ----- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------ |
| 1     | A: modo avião; tentar parar de compartilhar com um grupo                     | Mensagem de erro de conexão; grupos inalterados                                | NOT EXECUTED |
| 2     | A: religar a rede; repetir                                                   | Funciona; nenhum grupo tirado duas vezes                                       | NOT EXECUTED |
| 3     | A: com trajeto em andamento, sair e entrar com outra conta no mesmo aparelho | Nada do trajeto da conta anterior aparece nem é enviado (localização, bateria) | NOT EXECUTED |

### MULTI-GROUP-JOURNEY-ANDROID-07 — compatibilidade com o 0.1.0 (6)

| Passo | Ação                                                                  | Esperado                                                   | AF           |
| ----- | --------------------------------------------------------------------- | ---------------------------------------------------------- | ------------ |
| 1     | B com o app **0.1.0 (6)**: acompanhar trajeto de A com os dois grupos | Vê o trajeto com o nome "Família"; notificações normais    | NOT EXECUTED |
| 2     | A com o app **0.1.0 (6)**: criar trajeto                              | Funciona com um grupo, como sempre                         | NOT EXECUTED |
| 3     | API com `MULTI_GROUP_JOURNEYS_ENABLED=false`; A com o build novo      | Só um grupo selecionável (botões de opção); criação normal | NOT EXECUTED |

### MULTI-GROUP-JOURNEY-ANDROID-08 — saída antes da migration 0015

Pré-requisito: a API de homologação ainda **sem** a 0015 (versão da `main`
anterior a este PR); deploy da 0015 só no passo 4, com autorização.

| Passo | Ação                                                                           | Esperado                                                                            | AF           |
| ----- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------ |
| 1     | A com o app 0.1.0 (6): trajeto em "Família", com localização e prazo de 15 min | B vê o trajeto e a posição de A                                                     | NOT EXECUTED |
| 2     | A: sair de "Família" (A continua em "Trabalho")                                | Com a API antiga, B ainda vê o trajeto: é o problema corrigido                      | NOT EXECUTED |
| 3     | B: deixar o trajeto aberto; notificações ativas                                | —                                                                                   | NOT EXECUTED |
| 4     | Deploy da API com a 0015 (homologação)                                         | B: "não está disponível para você"; a lista de "Família" não mostra o trajeto       | NOT EXECUTED |
| 5     | A: aparelho em uso, ou voltar ao app                                           | O GPS de A para em segundos (envio recusado ou resync); o trajeto aparece cancelado | NOT EXECUTED |
| 6     | Esperar o prazo vencer                                                         | Nenhuma notificação de atraso para B nem para "Trabalho"                            | NOT EXECUTED |
| 7     | C (de "Trabalho")                                                              | Nunca viu nem vê o trajeto: nenhum grupo é acrescentado                             | NOT EXECUTED |

### MULTI-GROUP-JOURNEY-ANDROID-09 — histórico de quem saiu do grupo

| Passo | Ação                                                          | Esperado                                                              | AF           |
| ----- | ------------------------------------------------------------- | --------------------------------------------------------------------- | ------------ |
| 1     | A: trajeto em "Família" com localização; CHEGUEI EM SEGURANÇA | B vê o trajeto encerrado na lista do grupo                            | NOT EXECUTED |
| 2     | A: sair de "Família"                                          | —                                                                     | NOT EXECUTED |
| 3     | B: lista de "Família" e link do trajeto                       | O trajeto de A some; "não está disponível para você"; nenhuma posição | NOT EXECUTED |
| 4     | A: meus trajetos                                              | Continua vendo o próprio histórico                                    | NOT EXECUTED |

Automação: `apps/api/tests/multi-group-journeys.test.ts`,
`apps/api/tests/migration-0015-journey-groups.test.ts` (0015 sobre dados reais
anteriores a ela, inclusive saídas antes da migration),
`apps/api/e2e/multi-group-journey.e2e.ts` (processo real; flag ligada e depois
desligada) e `apps/mobile/src/screens/journeys/__tests__/MultiGroupJourney.test.tsx`.

## 24. Foto de perfil e avatar no mapa v1 (ADR 0022)

Pré-requisitos, cada um com autorização própria:

- uma API de **homologação** com a migration `0016_user_profile_photos` e
  `PROFILE_PHOTOS_ENABLED=true`;
- um build gerado a partir deste PR (a câmera deixa de ser bloqueada);
- só contas e grupos de teste, e fotos **de teste** (objetos ou paisagens; não
  usar rosto de terceiros).

Aparelhos:

- **A**: conta com foto, membro de "Família" e "Trabalho";
- **B**: só em "Família";
- **C**: só em "Trabalho";
- **E**: externo (nenhum grupo em comum com A).

### PROFILE-AVATAR-ANDROID-01 — cadastro com e sem foto

| Passo | Ação                                            | Esperado                                                                                                         | AF           |
| ----- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------ |
| 1     | Criar conta nova                                | Depois do cadastro aparece "Personalize seu perfil" com "Adicionar depois"; **nenhum** pedido de permissão ainda | NOT EXECUTED |
| 2     | Tocar "Adicionar depois"                        | Home normal; avatar com iniciais ao lado do "Olá"; SOS disponível                                                | NOT EXECUTED |
| 3     | Criar outra conta → "Escolher da galeria"       | Abre o seletor de fotos do sistema **sem** pedir permissão de armazenamento                                      | NOT EXECUTED |
| 4     | Escolher foto e recortar (1:1)                  | Prévia circular + "Usar esta foto" / "Escolher outra" / "Cancelar"                                               | NOT EXECUTED |
| 5     | "Usar esta foto"                                | Progresso "Enviando… N%" e depois "Foto de perfil atualizada."; vai à Home com a foto                            | NOT EXECUTED |
| 6     | Ativar modo avião no meio de um envio (repetir) | Mensagem de conexão + "Tentar novamente"; a conta continua utilizável                                            | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-02 — câmera sob demanda

| Passo | Ação                                                              | Esperado                                                                          | AF           |
| ----- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------ |
| 1     | Meu perfil → "Tirar foto"                                         | Só agora o Android pede a câmera                                                  | NOT EXECUTED |
| 2     | Negar                                                             | "Sem permissão para usar a câmera…"; "Escolher da galeria" continua funcionando   | NOT EXECUTED |
| 3     | Negar de novo com "Não perguntar novamente" (ou negar duas vezes) | Mensagem de bloqueio + "Abrir configurações"                                      | NOT EXECUTED |
| 4     | Permitir nas configurações e voltar                               | "Tirar foto" abre a câmera; enviar funciona                                       | NOT EXECUTED |
| 5     | Configurações → Apps → SafeCircle → Permissões                    | Só Localização, Notificações e Câmera; **sem** Fotos/Arquivos e **sem** Microfone | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-03 — trocar, remover e outro aparelho

| Passo | Ação                                                                         | Esperado                                                                             | AF           |
| ----- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------ |
| 1     | A: Meu perfil → trocar a foto                                                | Nova foto em A; B vê a nova ao reabrir a lista do grupo (sem precisar sair da conta) | NOT EXECUTED |
| 2     | A: "Remover foto" → confirmar                                                | Iniciais em A; B volta às iniciais na próxima abertura                               | NOT EXECUTED |
| 3     | A em dois aparelhos: trocar no 1º e depois tentar trocar no 2º sem atualizar | 2º mostra "Sua foto mudou em outro aparelho…"; nada é sobrescrito                    | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-04 — quem vê

| Passo | Ação                                  | Esperado                                                                       | AF           |
| ----- | ------------------------------------- | ------------------------------------------------------------------------------ | ------------ |
| 1     | B e C: abrir os grupos em comum com A | Avatar de A na lista de membros                                                | NOT EXECUTED |
| 2     | E: qualquer tela                      | Nunca vê a foto de A (não há tela que mostre A para E)                         | NOT EXECUTED |
| 3     | B sai de "Família"                    | B deixa de ver a foto de A (iniciais em até 10 min sem rede; na hora com rede) | NOT EXECUTED |
| 4     | A convida E e E **não** aceita        | E continua sem ver a foto de A                                                 | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-05 — mapa no SOS comum e discreto

| Passo | Ação                                                 | Esperado                                                                                                                             | AF           |
| ----- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| 1     | A dispara SOS em "Família" e compartilha localização | B: mapa com marcador **circular** com a foto de A, borda vermelha, título com o nome; precisão e "última atualização" iguais a antes | NOT EXECUTED |
| 2     | A anda 100 m                                         | Marcador se move sem piscar, sem recentralizar quando B arrastou o mapa; sem novo download (ver logs)                                | NOT EXECUTED |
| 3     | Desligar a internet de B por 3 min                   | Marcador cinza (desatualizado), foto mantida; o mapa não trava                                                                       | NOT EXECUTED |
| 4     | A dispara **SOS discreto**                           | Notificação de B **sem** foto; dentro do app, mapa com avatar como no SOS comum                                                      | NOT EXECUTED |
| 5     | Tela de bloqueio de B                                | Nenhuma foto em notificação                                                                                                          | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-06 — mapa no trajeto e no trajeto multigrupos

| Passo | Ação                                                         | Esperado                                                                                       | AF           |
| ----- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------ |
| 1     | A inicia trajeto para "Família" e "Trabalho" com localização | B e C veem o avatar de A no mapa; destino e Local Seguro continuam com os marcadores de sempre | NOT EXECUTED |
| 2     | Conta sem foto (B) inicia trajeto                            | Marcador com as iniciais de B; nada fica esperando a foto                                      | NOT EXECUTED |
| 3     | Rede lenta (3G simulado) ao abrir o trajeto                  | Mapa e posição aparecem primeiro; a foto entra depois, sem atrasar o mapa                      | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-09 — foto dentro do anel (regressão da 0.1.0 (7))

Achado em aparelho: o marcador aparecia só com o anel vermelho, sem a foto, mesmo
com zoom, saindo e voltando ou reabrindo o app. Causa: no react-native-maps
(Android/Fabric) o marcador só é recapturado enquanto um contador nativo, que
sobe com props do próprio marcador, é maior que zero; a foto decodifica depois.
Correção: capturas explícitas (`redraw()`) quando a foto/iniciais desenham ou a
borda muda.

| Passo | Ação                                                                  | Esperado                                                                 | AF           |
| ----- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| 1     | A (com foto) inicia trajeto com localização; A abre o próprio trajeto | Marcador com a **foto de A dentro do anel** em até ~2 s                  | NOT EXECUTED |
| 2     | B abre o mesmo trajeto                                                | Mesma foto no marcador                                                   | NOT EXECUTED |
| 3     | B: sair da tela e voltar; zoom; fechar e reabrir o app                | A foto continua no marcador em todos os casos                            | NOT EXECUTED |
| 4     | A troca a foto                                                        | B vê a nova foto no marcador em até ~2 min (revalidação), sem anel vazio | NOT EXECUTED |
| 5     | A remove a foto                                                       | Marcador passa às iniciais de A (sem anel vazio)                         | NOT EXECUTED |
| 6     | B sem internet por 3 min                                              | Borda cinza (desatualizado) aparece no marcador, foto mantida            | NOT EXECUTED |
| 7     | Repetir 1–3 num SOS comum e num SOS discreto                          | Mesmo resultado                                                          | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-07 — logout, troca de conta e exclusão

| Passo | Ação                                 | Esperado                                                                        | AF           |
| ----- | ------------------------------------ | ------------------------------------------------------------------------------- | ------------ |
| 1     | A: sair; B: entrar no mesmo aparelho | Nenhuma foto de A ou de terceiros aparece antes de B carregar as próprias telas | NOT EXECUTED |
| 2     | A: Excluir minha conta               | A prévia cita a foto de perfil; depois da exclusão, B só vê iniciais            | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-08 — compatibilidade e flag

| Passo | Ação                                                       | Esperado                                                                                                 | AF           |
| ----- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------ |
| 1     | App publicado 0.1.0 (6) contra a API com a flag ligada     | Tudo como antes (sem fotos); login, grupos, SOS e trajetos normais                                       | NOT EXECUTED |
| 2     | Build novo contra a API com `PROFILE_PHOTOS_ENABLED=false` | Sem etapa no cadastro; Meu perfil mostra "ainda não está disponível"; iniciais em todo lugar; SOS normal | NOT EXECUTED |
| 3     | Flag desligada com foto já existente                       | "Remover foto" funciona; religar a flag devolve as fotos que não foram removidas                         | NOT EXECUTED |

### PROFILE-AVATAR-ANDROID-09 — desempenho e memória

| Passo | Ação                                                 | Esperado                                                                    | AF           |
| ----- | ---------------------------------------------------- | --------------------------------------------------------------------------- | ------------ |
| 1     | Grupo com 10 membros com foto: abrir e rolar a lista | Rolagem fluida; no máximo 3 downloads simultâneos                           | NOT EXECUTED |
| 2     | SOS ativo por 15 min com o mapa aberto               | Sem aumento contínuo de memória; bateria parecida com a de antes do recurso | NOT EXECUTED |

## 25. Formulários de autenticação: teclado e mostrar/ocultar senha

Correção da usabilidade dos formulários de Entrar, Criar conta e da confirmação
de senha em Excluir conta. **Nenhum destes roteiros foi executado.** A correção
do teclado sobreposto só pode ser declarada validada depois de rodar em
aparelho ou emulador Android.

Causa raiz (para orientar quem testa): no Expo SDK 57 o Android roda em
edge-to-edge, e nesse modo o `adjustResize` não encolhe mais a janela quando o
teclado abre. As telas só compensavam o teclado no iOS. Agora a área do
formulário mede onde o teclado começa e reserva só a parte coberta, sem número
fixo por aparelho.

Pré-requisitos:

- build gerado a partir do PR desta correção (nenhuma flag nova; nenhum
  recurso do servidor muda);
- conta de teste; nunca usar senha real em gravação de tela.

Variações a repetir em cada roteiro marcado com \*:

- **V1** Samsung S26 com Teclado Samsung;
- **V2** o mesmo aparelho com Gboard;
- **V3** tela pequena (≤ 5,5" ou emulador 720×1280);
- **V4** fonte e tamanho de exibição no máximo (Configurações → Tela);
- **V5** navegação por gestos e por 3 botões.

### AUTH-KEYBOARD-ANDROID-01 — sequência de campos\*

| Passo | Ação                                              | Esperado                                                               | AF           |
| ----- | ------------------------------------------------- | ---------------------------------------------------------------------- | ------------ |
| 1     | Criar conta → tocar em Nome                       | Teclado mostra "Próximo" (seta)                                        | NOT EXECUTED |
| 2     | "Próximo" em Nome, E-mail e Senha                 | Foco vai para E-mail, Senha e Confirmar senha; o teclado **não** fecha | NOT EXECUTED |
| 3     | Em Confirmar senha, tecla "Concluir" (✓)          | Teclado fecha; a conta **não** é criada sozinha                        | NOT EXECUTED |
| 4     | Tocar direto em qualquer campo, em qualquer ordem | O campo tocado recebe o foco                                           | NOT EXECUTED |
| 5     | Entrar → "Próximo" no E-mail; "Concluir" na Senha | Foco vai para Senha; depois o teclado fecha **sem** entrar             | NOT EXECUTED |

### AUTH-KEYBOARD-ANDROID-02 — teclado não cobre os campos\*

| Passo | Ação                                                          | Esperado                                                                        | AF           |
| ----- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------ |
| 1     | Criar conta → tocar em Senha                                  | Senha fica inteira **acima** do teclado (rótulo, campo e o que é digitado)      | NOT EXECUTED |
| 2     | Tocar em Confirmar senha e digitar                            | Confirmar senha e o aviso "As senhas…" ficam visíveis acima do teclado          | NOT EXECUTED |
| 3     | Com o teclado aberto, rolar até o fim                         | Mensagens de validação e o botão "Criar conta" alcançáveis                      | NOT EXECUTED |
| 4     | Fechar o teclado (gesto/Voltar)                               | O formulário volta ao normal, **sem** faixa vazia embaixo                       | NOT EXECUTED |
| 5     | Com o teclado fechado, Voltar do Android                      | Comportamento de antes (sai da tela/app como hoje)                              | NOT EXECUTED |
| 6     | Ativar/desativar a barra de sugestões do teclado e repetir 2  | O campo continua visível com a nova altura do teclado                           | NOT EXECUTED |
| 7     | Excluir conta → etapa de senha                                | Campo de senha e "Continuar" visíveis acima do teclado                          | NOT EXECUTED |
| 8     | Abrir outras telas com campos (criar grupo, convite, trajeto) | Mesmo comportamento de antes desta correção (nenhuma mudança global de teclado) | NOT EXECUTED |

### AUTH-KEYBOARD-ANDROID-03 — mostrar e ocultar senha\*

| Passo | Ação                                          | Esperado                                                                                 | AF           |
| ----- | --------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------ |
| 1     | Abrir Criar conta                             | Senha e Confirmar senha ocultas; ícone de olho riscado em cada uma                       | NOT EXECUTED |
| 2     | Digitar e tocar no olho da Senha              | Senha aparece; Confirmar senha continua oculta; ícone muda; teclado **continua aberto**  | NOT EXECUTED |
| 3     | Mover o cursor para o meio e alternar de novo | Texto preservado; foco no mesmo campo; cursor no mesmo lugar (quando o teclado permitir) | NOT EXECUTED |
| 4     | TalkBack ligado: focar no ícone               | Lê "Mostrar senha"/"Ocultar senha", botão, e o campo a que se refere                     | NOT EXECUTED |
| 5     | Repetir em Entrar e em Excluir conta          | Mesmo comportamento                                                                      | NOT EXECUTED |

### AUTH-KEYBOARD-ANDROID-04 — senhas iguais/diferentes e envio

| Passo | Ação                                              | Esperado                                                                        | AF           |
| ----- | ------------------------------------------------- | ------------------------------------------------------------------------------- | ------------ |
| 1     | Senha "frase longa de teste", confirmação parcial | Aviso discreto "As senhas ainda não coincidem."                                 | NOT EXECUTED |
| 2     | Completar a confirmação igual                     | "As senhas coincidem."                                                          | NOT EXECUTED |
| 3     | Senha com menos de 12 caracteres → Criar conta    | Mesma regra de antes (mínimo de 12); conta não criada                           | NOT EXECUTED |
| 4     | Dados válidos → Criar conta                       | Conta criada normalmente; segue para a etapa de foto (se ligada) ou para a Home | NOT EXECUTED |

### AUTH-KEYBOARD-ANDROID-05 — gerenciador de senhas

| Passo | Ação                                                                 | Esperado                                                         | AF           |
| ----- | -------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------ |
| 1     | Entrar com o Gerenciador de Senhas do Google (ou Samsung Pass) ativo | Sugestão de preenchimento no E-mail/Senha; preenche os dois      | NOT EXECUTED |
| 2     | Depois de preencher, alternar mostrar/ocultar                        | Valor preenchido preservado                                      | NOT EXECUTED |
| 3     | Criar conta: aceitar "senha sugerida" (se oferecida)                 | Senha preenchida; oferta para salvar após o cadastro, como antes | NOT EXECUTED |
| 4     | Conferir logs (`adb logcat`) durante os roteiros                     | Nenhuma senha ou valor de campo aparece nos logs                 | NOT EXECUTED |

## 26. Patches do Expo SDK 57 — localização, TaskManager e push (issue #75)

O alinhamento dos patches do SDK 57 mudou código nativo do foreground service
de localização (`expo-location` 57.0.18 → 57.0.24), das tarefas em segundo
plano (`expo-task-manager` 57.0.18 → 57.0.24, `expo-modules-core` 57.0.18 →
57.0.26) e do push (`expo-notifications` 57.0.19 → 57.0.26). Manifest e
permissões **não** mudaram. Os testes automatizados não exercitam esse código
nativo: **nada aqui está validado até rodar no aparelho**, no **mesmo APK da
homologação integrada**.

Pré-requisitos (cada um exige autorização própria): build de teste gerado a
partir da main com o alinhamento, API de homologação, dois aparelhos (**A**
compartilha, **B** é membro do grupo) e só contas e grupos de teste. Em A,
manter `adb logcat` capturando `LocationTaskService`, `LocationTaskConsumer`,
`TaskService` e `AndroidRuntime` (crashes/ANR), e conferir que nenhuma
coordenada ou token aparece no log do app.

### EXPO-PATCH-ANDROID-01 — foreground service: liga, desliga e some

| Passo | Ação                                                               | Esperado                                                                                        | AF           |
| ----- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------ |
| 1     | A: ligar a localização ao vivo (SOS ou trajeto) e desligar em ~1 s | A notificação do serviço aparece e **some**; nenhuma fica presa                                 | NOT EXECUTED |
| 2     | Repetir 5 vezes seguidas, alternando SOS e trajeto                 | Nenhuma notificação presa; nenhum ANR ("não está respondendo") nem crash                        | NOT EXECUTED |
| 3     | Ligar e manter: conferir a notificação                             | Notificação do SafeCircle sempre visível enquanto compartilha (título e texto do app)           | NOT EXECUTED |
| 4     | Encerrar o SOS / concluir o trajeto com a localização ligada       | Notificação some em segundos; B para de receber posições                                        | NOT EXECUTED |
| 5     | Após o passo 4, aguardar 5 min com o app em segundo plano          | **Nenhuma** coleta: sem notificação do serviço, sem posições novas em B, sem ícone de GPS ativo | NOT EXECUTED |

### EXPO-PATCH-ANDROID-02 — tela bloqueada, conectividade e permissão

| Passo | Ação                                                                            | Esperado                                                                                                       | AF           |
| ----- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------ |
| 1     | A: trajeto com localização; bloquear a tela 5 min e desbloquear                 | B continua recebendo posições durante o bloqueio; notificação do serviço visível na tela bloqueada             | NOT EXECUTED |
| 2     | A: modo avião 2 min durante o trajeto; desligar                                 | Envio retoma sozinho (o `fetch` em segundo plano não trava); nenhum crash                                      | NOT EXECUTED |
| 3     | A: com o compartilhamento ligado, revogar a localização em Configurações → Apps | **Sem crash** (nem agora nem ao reabrir); o serviço para; o app mostra o estado sem localização                | NOT EXECUTED |
| 4     | A: reabrir o app depois do passo 3                                              | Não volta a coletar sozinho; pede a permissão só por ação explícita; nenhuma permissão de "sempre" é oferecida | NOT EXECUTED |
| 5     | Conferir Configurações → Apps → SafeCircle → Permissões                         | Localização só "durante o uso"/"perguntar"; **não** existe a opção "Permitir o tempo todo"                     | NOT EXECUTED |

### EXPO-PATCH-ANDROID-03 — sessão: logout e troca de conta

| Passo | Ação                                                            | Esperado                                                                              | AF           |
| ----- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------ |
| 1     | A: compartilhando localização, fazer logout                     | Serviço e notificação somem; B deixa de receber posições                              | NOT EXECUTED |
| 2     | A: entrar com outra conta de teste                              | Nenhum compartilhamento da conta anterior continua; nenhuma coleta até ação explícita | NOT EXECUTED |
| 3     | A: SOS discreto configurado; abrir o app depois do logout/login | Nenhuma localização inicia sozinha; o SOS discreto só liga localização se acionado    | NOT EXECUTED |

### EXPO-PATCH-ANDROID-04 — push: registro, recuperação e toque

| Passo | Ação                                                                             | Esperado                                                                                            | AF           |
| ----- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------ |
| 1     | B: instalação limpa, **sem internet** no primeiro login; depois ligar a internet | O registro do push se recupera **sem reiniciar o app** (nova tentativa ao voltar ao primeiro plano) | NOT EXECUTED |
| 2     | A: acionar SOS com B de tela bloqueada                                           | B recebe o push no canal de emergência, com som/vibração, sem coordenadas no texto                  | NOT EXECUTED |
| 3     | B: tocar no push com o app **fechado** (cold start)                              | Abre os detalhes **do mesmo** alerta, uma vez só (sem navegar duas vezes)                           | NOT EXECUTED |
| 4     | B: tocar no push com o app em segundo plano                                      | Abre os detalhes do alerta, uma vez só                                                              | NOT EXECUTED |
| 5     | B: depois do passo 3, voltar à Home e reabrir o app                              | **Não** reabre o alerta antigo sozinho                                                              | NOT EXECUTED |

### EXPO-PATCH-ANDROID-05 — atualização do app, ANR e bateria

| Passo | Ação                                                                                                             | Esperado                                                                                         | AF           |
| ----- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------ |
| 1     | **Ambiente isolado, mesma assinatura:** com 0.1.0 (6) instalado e compartilhando, instalar o build novo por cima | Nenhum ANR "startForegroundService() did not then call startForeground()"; nenhum crash ao abrir | NOT EXECUTED |
| 2     | Abrir o app atualizado                                                                                           | Compartilhamento anterior **não** continua sozinho; nada coleta até ação explícita               | NOT EXECUTED |
| 3     | Trajeto de 30 min com tela bloqueada, bateria acima de 50 %                                                      | Consumo anotado e comparado ao build anterior; sem aquecimento anormal                           | NOT EXECUTED |
| 4     | Conferir `adb logcat` de todos os roteiros                                                                       | Nenhum `FATAL EXCEPTION`, ANR, coordenada, token ou e-mail                                       | NOT EXECUTED |

Automação relacionada (não substitui o aparelho): `background-location.test.ts`
(opções do serviço, desligar no meio do start, órfão desligado),
`LiveLocationLifecycle.test.tsx`, `device-registration.test.ts` e
`notifications.service.test.ts`. Acompanhamento: issue #75.

## Registro de execução

| Data | Aparelho / SO | Build (profile, versionCode) | Executor | Itens PASS | Itens FAIL | Observações |
| ---- | ------------- | ---------------------------- | -------- | ---------- | ---------- | ----------- |
|      |               |                              |          |            |            |             |
