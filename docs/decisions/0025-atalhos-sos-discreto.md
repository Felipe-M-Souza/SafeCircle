# ADR 0025 — Atalhos do sistema para abrir o SOS discreto

Status: proposto — 2026-12-29 (PR #92, missões 05.02 e 05.03)
Estende: ADR 0018 (SOS discreto)

## Problema

O SOS discreto só podia ser aberto de dentro do app (Início e Central de SOS).
Em uma situação de risco, desbloquear o aparelho, achar o ícone e navegar até a
área discreta custa tempo e atenção. A pessoa precisa chegar ao fluxo discreto
mais rápido, por gestos que o próprio Android oferece, **sem** aumentar o risco
de pedidos acidentais e **sem** contornar as proteções do sistema.

## Decisão

### 1. Atalhos só ABREM o fluxo; o envio continua exigindo o gesto

Quatro portas de entrada levam ao `safecircle://sos-discreto`. O app aceita só
esse link, sem parâmetros. A origem (`configuracoes-rapidas`, `atalho-icone`,
`botao-lateral`) é só informativa.

| Atalho                                | Mecanismo oficial                                                                                       | Observação                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Configurações rápidas                 | `TileService`                                                                                           | Pedido automático de inclusão só no Android 13+ (`requestAddTileService`) |
| Ícone do app (tocar e segurar)        | atalho dinâmico (`ShortcutManagerCompat.pushDynamicShortcut`)                                           | Some quando os atalhos são desligados                                     |
| Tela inicial                          | atalho fixado (`requestPinShortcut`)                                                                    | O launcher decide; desligar os atalhos desativa o fixado                  |
| Botão lateral Samsung (pressionar 2×) | entrada de launcher própria (`ShortcutLauncherActivity`, desligada por padrão) escolhida em "Abrir app" | Só aparece se a pessoa criar a entrada                                    |

Todas abrem a aba SOS no modo discreto, com o grupo de emergência
pré-selecionado. O **envio** continua exigindo:

- segurar por 2 s;
- uma contagem de 3 s, cancelável;
- o mesmo caminho idempotente do SOS discreto (ADR 0018).

Nenhum atalho liga para serviços de emergência.

### 2. Consentimento e controle

- Tudo começa desligado. Os atalhos só são ativados por toque explícito em
  Perfil › Preferências de segurança › SOS discreto, e só com o SOS discreto
  ligado.
- Desligar os atalhos (ou o SOS discreto) remove o atalho dinâmico, desativa o
  fixado e a entrada do botão lateral, e faz o bloco abrir só o app.
- **Modo de treinamento:** o atalho abre o fluxo em treino. O gesto e a
  contagem funcionam, mas nada é enviado. Se a leitura dessa preferência
  falhar, o envio real fica **bloqueado** naquela abertura (nunca vira envio
  real por erro).
- O grupo de emergência só muda na tela depois de salvo. Se não estiver
  definido, vale o primeiro grupo da lista, reaplicado a cada abertura.

### 3. O que NÃO é usado

Nada disso foi usado:

- AccessibilityService;
- root;
- APIs privadas;
- áudio fictício ou MediaSession para capturar o volume;
- captura de teclas em segundo plano;
- exibição sobre a tela de bloqueio;
- `SYSTEM_ALERT_WINDOW`.

O módulo não declara nenhuma `uses-permission`.

## Acionamento por gesto físico SEM interação com a tela (avaliado)

A missão 05.03 pediu para investigar mecanismos **oficiais** que enviem o SOS
por gesto físico, sem tocar na tela.

| Mecanismo                                                                               | Viável para um app de terceiros?                                                                                       | Conclusão                                                                                                                       |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Botão lateral Samsung, "Abrir app"                                                      | Abre uma Activity nossa; com o aparelho bloqueado, a One UI pede o desbloqueio                                         | Viável para **abrir**. Enviar direto ao abrir transformaria um duplo toque no bolso em alerta real para o grupo → **rejeitado** |
| "Enviar mensagens SOS" da Samsung / "Emergência SOS" do Android 12+ (5 toques no botão) | Recurso do sistema, sem API para terceiros; pode **ligar para a emergência**                                           | Fora do app. A pessoa pode configurar em paralelo; o SafeCircle não depende dele nem o aciona                                   |
| Teclas de volume                                                                        | Só com o app em primeiro plano (`onKeyDown`); em segundo plano exigiria AccessibilityService ou MediaSession com áudio | **Proibido** pelas regras da missão                                                                                             |
| Toque traseiro (Quick Tap, Pixel)                                                       | Abre um app; não existe na Samsung                                                                                     | Equivale ao botão lateral                                                                                                       |
| Relógio (Galaxy Watch / Wear OS)                                                        | Tile ou complicação com gesto de segurar no pulso                                                                      | O caminho oficial mais promissor para "sem a tela do celular". **Roadmap**, não implementado                                    |

**Decisão:** nenhum mecanismo oficial permite que um app de terceiros envie um
alerta a partir de um gesto físico sem passar pela tela **e** com proteção
adequada contra acionamento acidental. Fica valendo a solução atual: o gesto
abre o fluxo discreto e o envio exige confirmação.

## Consequências

- O SOS normal e o acionamento dentro do app continuam iguais e sempre
  disponíveis.
- Riscos residuais:
  - o seletor da Samsung pode não listar a entrada em alguns modelos ou versões
    da One UI;
  - um atalho fixado e desativado continua visível na tela inicial (o launcher
    não permite removê-lo), mas só abre o app;
  - o nome do bloco ("SafeCircle") aparece nas Configurações rápidas.
- Tudo depende de homologação física no S26 antes de qualquer publicação.
