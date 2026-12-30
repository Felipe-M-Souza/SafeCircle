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
- Para os dados que o **código do SafeCircle** trata, nenhuma transferência é
  "compartilhamento": a localização é vista por **outros usuários do mesmo
  grupo dentro do app**, por ação da pessoa — isso é funcionalidade, não
  "compartilhamento" no formulário. Não confundir as duas coisas na ficha.
- A resposta **final** de "Seu app compartilha dados com terceiros?" depende
  também do **Google Maps SDK for Android**, que coleta dados por conta própria
  (seção abaixo). Até essa classificação ser concluída:
  `PENDING — não preencher esta resposta na Play Console até concluir a classificação do Maps SDK.`

### Respostas gerais

| Pergunta do formulário                                   | Resposta                                                                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O app coleta ou compartilha algum tipo de dado exigido?  | **Sim** (coleta)                                                                                                                                                                |
| Seu app compartilha dados com terceiros?                 | `PENDING — não preencher esta resposta na Play Console até concluir a classificação do Maps SDK.`                                                                               |
| Todos os dados coletados são criptografados em trânsito? | **Sim** (HTTPS/WSS; `usesCleartextTraffic=false`)                                                                                                                               |
| Há forma de a pessoa pedir a exclusão dos dados?         | **Sim** — no app ("Excluir minha conta", com senha) e fora do app, por e-mail `privacidade@softechconsulting.com.br`                                                            |
| URL de exclusão de conta (campo da Play Console)         | **`https://safecircle.softechconsulting.com.br/exclusao-conta`** — pedido por e-mail, sem instalar nem abrir o app; pré-condições, o que é excluído e o que fica retido/anônimo |
| Dados usados para publicidade ou marketing?              | **Não**. Sem SDK de anúncios, analytics ou crash reporting                                                                                                                      |

### Tipos de dados

| Categoria → tipo da Play                                                                                                                                                    | Coletado | Compartilhado | Efêmero | Obrigatório? | Finalidade (termos da Play)                                         | O que é, de fato, e retenção                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------- | ------- | ------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Localização → **Localização precisa**                                                                                                                                       | Sim      | Não           | Não     | Opcional     | Funcionalidade do app                                               | (1) ponto inicial ao acionar um alerta; (2) pontos do compartilhamento ao vivo de alerta/trajeto — 30 d após encerrar; (3) **Locais Seguros**: ponto + raio **armazenados no servidor até a pessoa excluir o local ou a conta**; (4) cópia do destino (ponto + raio) no trajeto — 90 d após o fim |
| Localização → **Localização aproximada**                                                                                                                                    | Sim      | Não           | Não     | Opcional     | Funcionalidade do app                                               | Android 12+ deixa a pessoa conceder só "aproximada"; nesse caso o app usa e envia a posição aproximada que o sistema entregar                                                                                                                                                                     |
| Informações pessoais → **Nome**                                                                                                                                             | Sim      | Não           | Não     | Obrigatório  | Funcionalidade do app; Gerenciamento da conta                       | Nome do perfil, visto pelos membros dos grupos da pessoa                                                                                                                                                                                                                                          |
| Informações pessoais → **Endereço de e-mail**                                                                                                                               | Sim      | Não           | Não     | Obrigatório  | Gerenciamento da conta; Funcionalidade do app                       | Login e convites                                                                                                                                                                                                                                                                                  |
| Informações pessoais → **IDs de usuário**                                                                                                                                   | Sim      | Não           | Não     | Obrigatório  | Gerenciamento da conta; Funcionalidade do app                       | Id interno (UUID) da conta                                                                                                                                                                                                                                                                        |
| Atividade no app → **Outro conteúdo gerado pelo usuário**                                                                                                                   | Sim      | Não           | Não     | Opcional     | Funcionalidade do app                                               | Nomes de grupos, **nomes de Locais Seguros** e destino textual do trajeto (texto livre)                                                                                                                                                                                                           |
| Atividade no app → **Outras ações**                                                                                                                                         | Sim      | Não           | Não     | Obrigatório  | Funcionalidade do app; Prevenção de fraudes, segurança e compliance | Alertas, check-ins e trajetos que a pessoa cria; auditoria interna só com ids (180 d, anonimizada após exclusão da conta)                                                                                                                                                                         |
| Dispositivo ou outros IDs → **IDs do dispositivo**                                                                                                                          | Sim      | Não           | Não     | Opcional     | Funcionalidade do app                                               | UUID de instalação **gerado pelo app** (não é ID de hardware nem de publicidade) e token de push da Expo, só se a pessoa permitir notificações                                                                                                                                                    |
| Fotos e vídeos → **Fotos** (**foto de perfil, ADR 0022, e foto do grupo, ADR 0026; ainda NÃO declarado: em 30/12/2026 a ficha de Data Safety não existia na Play Console**) | Sim      | Não           | Não     | Opcional     | Funcionalidade do app; Personalização                               | Uma foto de perfil escolhida pela pessoa (galeria pelo seletor do sistema ou câmera), reprocessada no servidor para 256×256 sem metadados; visível só a quem divide um grupo com ela; guardada até a pessoa remover ou excluir a conta                                                            |

### Status de bateria e conectividade (ADR 0020) — avaliação

Recurso **desligado** no servidor e sem build distribuído. As linhas abaixo
valem só quando ele for ligado num build publicado; até lá a ficha atual não
muda. Classificação feita pela definição oficial (Central de Ajuda do Play
Console, "Provide information for Google Play's Data safety section",
consultada em 2026-12-24): o tipo **Diagnóstico** (categoria "Informações e
desempenho do app") é descrito como "Information about the performance of your
app. For example battery life, loading time, latency, framerate, or any
technical diagnostics.".

| Categoria → tipo da Play                          | Coletado            | Compartilhado | Efêmero | Obrigatório? | Finalidade (termos da Play) | O que é, de fato, e retenção                                                                                                                                                                       |
| ------------------------------------------------- | ------------------- | ------------- | ------- | ------------ | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Informações e desempenho do app → **Diagnóstico** | Sim (quando ligado) | Não           | Não     | Opcional     | Funcionalidade do app       | Nível de bateria (0–100 ou não informado) e se está carregando, durante SOS ou Trajeto Seguro, com consentimento. Só a **última** amostra; apagada ao encerrar, revogar ou após 24 h sem renovação |
| (horário da última comunicação)                   | —                   | —             | —       | —            | —                           | É metadado gerado **no servidor** ao receber a amostra; não é dado lido do aparelho. Entra na mesma linha acima                                                                                    |

- **Coleta:** o dado sai do aparelho (a definição de "Collect" é transmitir
  para fora do aparelho), então é coletado. Não é efêmero: fica guardado até o
  fim da atividade ou 24 h.
- **Compartilhamento:** não. Ver pelos membros do grupo que a pessoa escolheu é
  funcionalidade iniciada por ela; Railway é prestador de serviço.
- **Acesso:** membros atuais do grupo da atividade, só enquanto ela está
  aberta; o titular na exportação.
- **Exclusão:** encerrar/revogar apaga na hora; registro sem amostra some em 30
  dias ou com a conta.
- **Não** é "Dispositivo ou outros IDs": nenhum IMEI, MAC, número de série ou
  ID de publicidade é lido. O `shareId` é gerado no servidor e vinculado à
  atividade, e a origem é a sessão de login.
- **Permissões:** nenhuma nova (`expo-battery` não declara permissão).
- **Apple App Privacy:** mesma natureza ("Diagnostics → Other Diagnostic
  Data"), vinculado à conta, não usado para rastreamento. Confirmar no
  preenchimento.

`PENDING — não preencher na Play Console até o recurso ser ligado num build publicado e esta classificação ser revisada por quem responde pelo formulário.`

**Não coletados pelo código do SafeCircle:** mensagens, fotos e vídeos, áudio,
arquivos e documentos, agenda, contatos, saúde e condicionamento físico,
informações financeiras, histórico de navegação, apps instalados,
diagnósticos/desempenho do app. (O Maps SDK pode coletar diagnósticos por conta
própria — ver abaixo.)
A senha não é um tipo de dado do formulário: é recebida no login/cadastro e
guardada só como hash.

### Google Maps SDK for Android — classificação PENDENTE

`PENDING — não preencher esta resposta na Play Console até concluir a classificação do Maps SDK.`

O app inclui o **Google Maps SDK for Android** (mapa nativo de
`react-native-maps`, provedor Google no Android). O SDK fala direto com o
Google, e a Play exige que os dados coletados por SDKs entrem na ficha do app.
O SafeCircle não entrega ao SDK nenhum dado além do que ele precisa para
desenhar a região exibida (marcador e círculo são desenhados localmente; a
camada "Minha localização" do SDK não é ligada).

A página oficial do Google com a divulgação de dados do SDK
(`developers.google.com/maps/documentation/android-sdk/play-data-disclosure`)
**não pôde ser lida** no ambiente em que este documento foi escrito (domínio
bloqueado na rede da sessão). Por isso nada abaixo é resposta: é a lista do
que precisa ser confirmado nela, com o tipo da Play **candidato**.

| Coletado automaticamente pelo SDK (conforme versão/configuração) | Tipo candidato no formulário Data Safety                                                       | Coletado? | Compartilhado? |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------- | -------------- |
| Metadados da requisição e do aparelho                            | Informações e desempenho do app → Outros dados de desempenho                                   | PENDING   | PENDING        |
| Métricas de falha / stack traces                                 | Informações e desempenho do app → Registros de falhas; Diagnóstico                             | PENDING   | PENDING        |
| Endereço IP                                                      | Localização → Localização aproximada (se usado para inferir posição) ou não declarável sozinho | PENDING   | PENDING        |
| Identificador pseudônimo do Maps SDK                             | Dispositivo ou outros IDs → IDs do dispositivo                                                 | PENDING   | PENDING        |
| Eventos de interação com o mapa, quando aplicável                | Atividade no app → Interações no app                                                           | PENDING   | PENDING        |

Como decidir "compartilhado", pela definição da Play, depois de ler a página
oficial:

1. Para cada item, usar o tipo, a finalidade e a marcação de
   "coletado/compartilhado" que o **Google declara** para o SDK.
2. Se o Google declarar que trata os dados **como prestador de serviço** do app
   (processamento em nome do desenvolvedor), a transferência **não** é
   compartilhamento; o item entra só como **coletado**.
3. Se o Google declarar uso **para finalidades próprias** (além de prestar o
   serviço ao app), a transferência **é** compartilhamento e a resposta geral
   passa a ser **Sim**, com as finalidades indicadas pelo Google.
4. Somar os itens confirmados à tabela de tipos de dados acima (sem apagar os
   do SafeCircle) e só então preencher a resposta geral.

### Permissões Android

Declaradas no `app.json`: `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`,
`POST_NOTIFICATIONS`. Adicionadas pelo plugin `expo-location` (serviço em
primeiro plano habilitado): `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`.
**Bloqueadas** em `blockedPermissions`: `ACCESS_BACKGROUND_LOCATION`,
microfone, contatos, armazenamento, Bluetooth e `SYSTEM_ALERT_WINDOW`.
`allowBackup=false`.

`SYSTEM_ALERT_WINDOW` (desenhar sobre outros apps) vem do modelo de projeto da
Expo, que a marca como opcional; nenhum recurso do SafeCircle a usa. **O AAB
0.1.0 (6) ainda a contém.** Só as variantes de debug continuam com ela, para o
painel de desempenho do React Native.

A lista completa e conferida do manifest final de release está em
`apps/mobile/android-permissions.json`. O workflow `Manifest Android` mescla o
manifest pelo Gradle e falha se uma permissão entrar ou sair sem revisão.

**Foto de perfil (ADR 0022) — muda esta seção quando for publicada:** a
**câmera (`CAMERA`) deixa de ser bloqueada**. Ela é declarada pelo
`expo-image-picker` e pedida **só** quando a pessoa toca em "Tirar foto". A
galeria usa o seletor de fotos do sistema, **sem** permissão de armazenamento
(`READ_EXTERNAL_STORAGE`/`WRITE_EXTERNAL_STORAGE` continuam bloqueadas; sem
`READ_MEDIA_IMAGES`). O microfone continua bloqueado (`microphonePermission:
false`). Enquanto a versão com foto não for publicada, a declaração atual da
Play continua valendo. **Nada foi alterado na Play Console.**

**Foto do grupo (missão 05.03):** usa o mesmo seletor e a mesma câmera da foto
de perfil. **Não muda permissões** e cabe no mesmo tipo de dado já previsto
(Fotos e vídeos → Fotos: coletado, não compartilhado com terceiros, opcional,
funcionalidade do app). Na revisão da Data Safety da versão 10, conferir que a
descrição cita "foto de perfil **ou do grupo**".

## Público-alvo — decisão PENDENTE

`PENDING — decidir antes do preenchimento da Play Console se o SafeCircle será realmente restrito a adultos ou se continuará sendo destinado também a famílias/menores.`

- Hoje a política de privacidade (seção "Crianças e adolescentes") diz que o
  SafeCircle **não exige idade mínima** e contempla crianças e adolescentes,
  com conta de criança de até 12 anos incompletos criada e acompanhada por um
  responsável. A faixa etária da Play Console precisa refletir essa decisão de
  produto, não ser escolhida para evitar regras.
- **Se a decisão for 18+:** antes de publicar, alinhar Termos de Uso, Política
  de Privacidade (remover/ajustar a seção de crianças), onboarding (aceite de
  idade) e a ficha da loja.
- **Se continuar para famílias/menores:** a faixa etária incluirá menores de
  13 e o app entra nas exigências da Política de Famílias da Play (SDKs
  permitidos, divulgações e conteúdo adequados) — revisar isso antes do envio,
  inclusive o Maps SDK.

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
  removidos; auditoria anonimizada por até 180 dias.
- **Exclusão fora do app** (exigência da Play):
  `https://safecircle.softechconsulting.com.br/exclusao-conta` — pedido por
  e-mail a `privacidade@softechconsulting.com.br` a partir do e-mail da conta,
  com confirmação de volta para esse endereço; sem instalar nem abrir o app.
  **Atenção operacional:** não há ferramenta de operador para atender esse
  pedido; hoje a exclusão só roda pela API autenticada. Antes de divulgar a
  URL, definir quem atende e como (procedimento documentado ou uma ferramenta
  administrativa que reutilize o serviço de exclusão de conta).
- Exportação dos próprios dados disponível pela API (`GET /me/privacy/export`).
  A tela no app para isso é pendência da Phase 13.
- **Foto de perfil (ADR 0022):** apagada junto com a conta e incluída na
  exportação. Remover a foto no app a apaga do servidor na hora. Backups seguem
  a retenção do banco.
- **Foto do grupo (missão 05.03):** apagada quando OWNER/ADMIN a remove ou
  quando o grupo é excluído. É dado do grupo (não entra na exportação
  individual).

## Diagnóstico

Nenhum vendor de crash reporting ou analytics nesta versão (recomendação para
a Phase 13 avaliar). O Google Maps SDK coleta métricas de falha por conta
própria — classificação pendente na seção de Data Safety. Métricas Prometheus são do servidor, sem dado pessoal,
protegidas por token.

## Identidade do app

- Nome: SafeCircle · slug: `safecircle` · scheme: `safecircle://`
- iOS `bundleIdentifier`: `com.safecircle.app` · Android `package`: `com.safecircle.app`
- Versão: `0.1.0` (`app.json`) · pacotes: `0.1.0-rc.1`
