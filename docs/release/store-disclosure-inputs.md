# Insumos para declarações nas lojas

Respostas técnicas, verificáveis no código da versão 0.1.0-rc.1, para preencher
o **Google Play Data Safety** e o **Apple App Privacy** na Phase 13. Quem
preenche os formulários decide a categoria oficial; aqui está o que o app
realmente faz.

## Google Play — Data Safety

Revisado em 2026-12-18 (Locais Seguros v1, ADR 0017), para o **teste interno /
fechado** da Play Console. Nada aqui é publicação em produção.

### Como a Play define "coletado" e "compartilhado"

- **Coletado** = o dado sai do aparelho e chega a um servidor nosso (API no
  Railway). Dado que fica só no aparelho não é "coletado".
- **Compartilhado** = o dado é transferido para um **terceiro**. **Não** contam
  como compartilhamento, pela definição da Play:
  - transferência para **prestadores de serviço** que processam em nosso nome
    (Railway — hospedagem e banco; Expo Push → FCM — entrega de notificação;
    Resend — envio de e-mail de convite);
  - transferência **iniciada pela própria pessoa**, que espera que ela aconteça:
    ver a posição dela pelos membros do grupo que ela escolheu, ou o grupo
    receber o aviso do alerta/trajeto que ela mesma criou.
- Portanto: **"Seu app compartilha dados com terceiros?" → Não.** A
  localização é vista por **outros usuários do mesmo grupo dentro do app**, por
  ação da pessoa — isso é funcionalidade, não "compartilhamento" no formulário.
  Não confundir as duas coisas na descrição da ficha.

### Respostas gerais

| Pergunta do formulário                                   | Resposta                                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| O app coleta ou compartilha algum tipo de dado exigido?  | **Sim** (coleta)                                                                                        |
| Todos os dados coletados são criptografados em trânsito? | **Sim** (HTTPS/WSS; `usesCleartextTraffic=false`)                                                       |
| Há forma de a pessoa pedir a exclusão dos dados?         | **Sim** — no app ("Excluir minha conta", com senha) e por e-mail `privacidade@softechconsulting.com.br` |
| Dados usados para publicidade ou marketing?              | **Não**. Sem SDK de anúncios, analytics ou crash reporting                                              |

### Tipos de dados

| Categoria → tipo da Play                                  | Coletado | Compartilhado | Efêmero | Obrigatório? | Finalidade (termos da Play)                                         | O que é, de fato, e retenção                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------- | -------- | ------------- | ------- | ------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Localização → **Localização precisa**                     | Sim      | Não           | Não     | Opcional     | Funcionalidade do app                                               | (1) ponto inicial ao acionar um alerta; (2) pontos do compartilhamento ao vivo de alerta/trajeto — 30 d após encerrar; (3) **Locais Seguros**: ponto + raio **armazenados no servidor até a pessoa excluir o local ou a conta**; (4) cópia do destino (ponto + raio) no trajeto — 90 d após o fim |
| Localização → **Localização aproximada**                  | Sim      | Não           | Não     | Opcional     | Funcionalidade do app                                               | Android 12+ deixa a pessoa conceder só "aproximada"; nesse caso o app usa e envia a posição aproximada que o sistema entregar                                                                                                                                                                     |
| Informações pessoais → **Nome**                           | Sim      | Não           | Não     | Obrigatório  | Funcionalidade do app; Gerenciamento da conta                       | Nome do perfil, visto pelos membros dos grupos da pessoa                                                                                                                                                                                                                                          |
| Informações pessoais → **Endereço de e-mail**             | Sim      | Não           | Não     | Obrigatório  | Gerenciamento da conta; Funcionalidade do app                       | Login e convites                                                                                                                                                                                                                                                                                  |
| Informações pessoais → **IDs de usuário**                 | Sim      | Não           | Não     | Obrigatório  | Gerenciamento da conta; Funcionalidade do app                       | Id interno (UUID) da conta                                                                                                                                                                                                                                                                        |
| Atividade no app → **Outro conteúdo gerado pelo usuário** | Sim      | Não           | Não     | Opcional     | Funcionalidade do app                                               | Nomes de grupos, **nomes de Locais Seguros** e destino textual do trajeto (texto livre)                                                                                                                                                                                                           |
| Atividade no app → **Outras ações**                       | Sim      | Não           | Não     | Obrigatório  | Funcionalidade do app; Prevenção de fraudes, segurança e compliance | Alertas, check-ins e trajetos que a pessoa cria; auditoria interna só com ids (180 d, anonimizada após exclusão da conta)                                                                                                                                                                         |
| Dispositivo ou outros IDs → **IDs do dispositivo**        | Sim      | Não           | Não     | Opcional     | Funcionalidade do app                                               | UUID de instalação **gerado pelo app** (não é ID de hardware nem de publicidade) e token de push da Expo, só se a pessoa permitir notificações                                                                                                                                                    |

**Não coletados:** mensagens, fotos e vídeos, áudio, arquivos e documentos,
agenda, contatos, saúde e condicionamento físico, informações financeiras,
histórico de navegação, apps instalados, diagnósticos/desempenho do app.
A senha não é um tipo de dado do formulário: é recebida no login/cadastro e
guardada só como hash.

**Ponto a conferir por quem preenche:** o app inclui o **Google Maps SDK for
Android** (mapa nativo). Ele é um SDK de terceiro que fala direto com o Google.
Consulte a orientação de Data Safety publicada pelo Google para esse SDK e
some à ficha o que ela indicar; o SafeCircle não envia ao SDK nenhum dado além
da região exibida no mapa.

### Permissões Android

Declaradas no `app.json`: `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`,
`POST_NOTIFICATIONS`. Adicionadas pelo plugin `expo-location` (serviço em
primeiro plano habilitado): `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`.
**Bloqueadas** em `blockedPermissions`: `ACCESS_BACKGROUND_LOCATION`, câmera,
microfone, contatos, armazenamento, Bluetooth. `allowBackup=false`.

## Apple — App Privacy (nutrition label)

| Categoria                           | Coletado?                                                                                                    | Vinculado à identidade? | Rastreamento? | Finalidade        |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------- | ------------- | ----------------- |
| Location — Precise Location         | Sim                                                                                                          | Sim (é da conta)        | Não           | App Functionality |
| Contact Info — Name                 | Sim                                                                                                          | Sim                     | Não           | App Functionality |
| Contact Info — Email Address        | Sim                                                                                                          | Sim                     | Não           | App Functionality |
| Identifiers — User ID               | Sim (id interno da conta)                                                                                    | Sim                     | Não           | App Functionality |
| Identifiers — Device ID             | Não (UUID de instalação gerado pelo app; não é IDFA/IDFV) — avaliar se a Apple exige declarar como Device ID | —                       | Não           | Notificações      |
| User Content — Other                | Sim (destino textual do trajeto, nomes de grupos e de Locais Seguros)                                        | Sim                     | Não           | App Functionality |
| Usage Data                          | Não                                                                                                          | —                       | Não           | —                 |
| Diagnostics                         | Não                                                                                                          | —                       | Não           | —                 |
| Sensitive Info / Health / Financial | Não                                                                                                          | —                       | —             | —                 |
| Contacts / Photos / Audio           | Não                                                                                                          | —                       | —             | —                 |

`NSLocationWhenInUseUsageDescription` declarada (texto em pt-BR no `app.json`).
**Sem** `NSLocationAlwaysAndWhenInUseUsageDescription`, sem background modes,
`ITSAppUsesNonExemptEncryption=false` (só HTTPS padrão).

## Localização precisa (`ACCESS_FINE_LOCATION`) — declaração atual

- **Por que precisa:** os recursos servem para encontrar a pessoa ou saber se
  ela chegou perto de um lugar; com posição aproximada (km) isso não funciona.
- **Quando o app pede** (sempre com o app aberto, por ação da pessoa):
  1. ao acionar um alerta de emergência (ponto inicial, se a permissão existir);
  2. ao ligar o compartilhamento ao vivo de um alerta ou trajeto — antes, a tela
     de consentimento "Compartilhar localização ao vivo" explica que só os
     membros daquele grupo verão a posição e que dá para parar a qualquer
     momento;
  3. ao tocar em "USAR LOCALIZAÇÃO ATUAL" no cadastro de um Local Seguro
     (leitura única; o ponto também pode ser escolhido tocando no mapa).
- **Permissão pedida:** só "durante o uso do app". Negar não bloqueia o app.
- A Play Console **não tem formulário próprio** para localização em primeiro
  plano: ela entra na Data Safety (acima) e na declaração de serviço em
  primeiro plano (abaixo).

## Localização em segundo plano — declaração

**Não usa `ACCESS_BACKGROUND_LOCATION`.** A permissão continua em
`blockedPermissions`, então **não** há formulário de localização em segundo
plano a preencher. Locais Seguros **não** criam geofence no aparelho nem
monitoram nada fora de um trajeto (ADR 0017): a entrada na área é verificada no
servidor, com os pontos de um compartilhamento ao vivo que a pessoa ligou.

## Serviço em primeiro plano `location` — declaração (Play Console)

O compartilhamento ao vivo continua com a tela bloqueada por um **serviço em
primeiro plano** do tipo `location` (`FOREGROUND_SERVICE_LOCATION`), sempre
iniciado por uma ação da pessoa com o app aberto e sempre com a notificação
fixa "SafeCircle: compartilhando sua localização" — "Seu grupo de confiança vê
onde você está. Toque para abrir e parar quando quiser." Fechar o app ou tocar
em parar encerra o serviço (ADR 0015).

Respostas sugeridas para o formulário:

| Campo                                          | Resposta                                                                                                                                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tipo de serviço                                | Localização (`location`)                                                                                                                                                            |
| O que a tarefa faz                             | Envia a posição da pessoa, enquanto ela mantém o compartilhamento ligado, aos membros do grupo de confiança escolhido por ela, durante um alerta de emergência ou um trajeto seguro |
| Por que precisa continuar com a tela bloqueada | Numa emergência ou a caminho de casa a pessoa costuma bloquear o celular; se as atualizações parassem, o grupo perderia a posição justamente quando precisa dela                    |
| Impacto se for adiado ou interrompido          | O grupo passa a ver uma posição desatualizada e pode não conseguir ajudar; a entrada na área do destino de um trajeto deixa de ser detectada                                        |
| Como a pessoa inicia e encerra                 | Inicia: botão de ativar localização ao vivo + tela de consentimento. Encerra: botão "PARAR", fim do alerta/trajeto ou fechar o app                                                  |
| Link do vídeo                                  | Link **não listado** do YouTube (ou Google Drive com acesso por link) — roteiro abaixo                                                                                              |

### Vídeo do serviço em primeiro plano — o que gravar

Gravação de tela do Android (60–120 s), com uma **conta de teste** e um grupo de
teste; nada de dados reais. Sem áudio é aceitável; use legendas ou texto curto
na edição se quiser. Passos, sem cortes no meio:

1. Abrir o SafeCircle já logado e mostrar a Home.
2. Iniciar um **Novo trajeto** (ou abrir um trajeto ativo) com
   "Compartilhar localização" ligado.
3. Tocar para ativar a localização ao vivo e mostrar a **tela de consentimento**
   inteira; tocar em "Compartilhar".
4. Se aparecer, mostrar o pedido de permissão do Android com
   **"Durante o uso do app"** sendo escolhido.
5. Mostrar o app enviando a posição (status ativo / mapa com o ponto).
6. **Puxar a barra de notificações** e mostrar a notificação fixa
   "SafeCircle: compartilhando sua localização".
7. **Bloquear a tela**, esperar alguns segundos, desbloquear e voltar ao app —
   mostrar que o compartilhamento continuou (horário da última atualização).
8. Opcional, mas ajuda o revisor: num segundo aparelho, a tela do membro do
   grupo vendo a posição atualizar.
9. Tocar em **"PARAR"**, confirmar, e mostrar que a notificação fixa
   **sumiu** da barra.

Não mostrar coordenadas, e-mails ou nomes reais. A mesma gravação pode ser
usada com um alerta em vez de trajeto, mas o trajeto evita acionar o grupo com
um "alerta de emergência" falso.

## Notificações push

- Só após permissão do sistema; a pessoa pode desativar nas configurações.
- Conteúdo: título fixo por tipo e ids. **Nunca** coordenadas, endereço ou
  e-mail — a notificação pode aparecer na tela bloqueada.
  - Alerta, check-in vencido, trajeto atrasado: texto fixo, sem nomes.
  - Convite: primeiro nome de quem convidou e nome do grupo.
  - Entrada na área do destino (Locais Seguros v1): "Chegou perto do destino" /
    "Felipe entrou na área de Casa." — nome da pessoa e **nome** do Local
    Seguro, nunca o ponto ou o raio. Não diz que a pessoa chegou em segurança.
- Entrega at-least-once: pode, raramente, chegar duplicada.

## Conta e exclusão

- Criação de conta com nome, e-mail e senha.
- Exclusão dentro do app, com senha. Pré-condições: transferir/resolver
  propriedade de grupos com outros membros e encerrar alertas/check-ins/
  trajetos em andamento. Depois: perfil, sessões, aparelhos, alertas próprios
  (com localização), check-ins, trajetos, Locais Seguros e participações
  removidos; auditoria
  anonimizada por até 180 dias.
- Exportação dos próprios dados disponível pela API (`GET /me/privacy/export`).
  A tela no app para isso é pendência da Phase 13.

## Diagnóstico

Nenhum vendor de crash reporting ou analytics nesta versão (recomendação para
a Phase 13 avaliar). Métricas Prometheus são do servidor, sem dado pessoal,
protegidas por token.

## Identidade do app

- Nome: SafeCircle · slug: `safecircle` · scheme: `safecircle://`
- iOS `bundleIdentifier`: `com.safecircle.app` · Android `package`: `com.safecircle.app`
- Versão: `0.1.0` (`app.json`) · pacotes: `0.1.0-rc.1`
