# ADR 0022 — Foto de Perfil e Avatar no Mapa v1

## Status

Proposto — branch `feat/profile-photo-map-avatar-v1`. Recurso atrás de
`PROFILE_PHOTOS_ENABLED=false` (padrão). Não altera o ADR 0007 (localização ao
vivo), o ADR 0018 (SOS discreto) nem o ADR 0021 (trajeto multigrupos): só
muda **como** a pessoa já autorizada aparece na tela.

## Contexto

Hoje as pessoas aparecem só pelo nome. No mapa de um SOS ou de um trajeto há um
alfinete vermelho genérico. Em teste real, o dono do produto pediu uma forma
rápida de reconhecer **quem** está no mapa e nas listas. Também pediu que a foto
fosse opcional e que nunca atrapalhasse cadastro, login ou emergência.

Uma foto de rosto é dado pessoal e pode identificar a pessoa fora do app. Este
ADR decide onde ela fica, quem pode vê-la, como é processada e o que acontece
quando o acesso acaba.

## Decisão

### Armazenamento: PostgreSQL, tabela própria

Nova tabela `user_profile_photos` (migration `0016_user_profile_photos`, só
adições):

| Coluna       | Tipo        | Regra                                                           |
| ------------ | ----------- | --------------------------------------------------------------- |
| `user_id`    | uuid        | PK; FK `users` **ON DELETE CASCADE** (uma foto por pessoa)      |
| `content`    | bytea       | Só a versão normalizada (JPEG 256×256)                          |
| `media_type` | text        | CHECK `= 'image/jpeg'`                                          |
| `width`      | integer     | CHECK 1–1024                                                    |
| `height`     | integer     | CHECK 1–1024                                                    |
| `byte_size`  | integer     | CHECK 1–131072 **e** `= octet_length(content)`                  |
| `version`    | text        | Aleatória (128 bits, base64url); vira o ETag. CHECK 16–64 chars |
| `created_at` | timestamptz |                                                                 |
| `updated_at` | timestamptz |                                                                 |

- **Nada em `users`**: o `SELECT` de usuário (login, `/me`, listas) não carrega
  bytes, e a foto pode ser apagada sem mexer na conta.
- **Nada de Base64 em JSON** de usuários, grupos, alertas ou trajetos. As
  respostas JSON carregam no máximo a **versão** (`profilePhoto: {version,
updatedAt}` em `/me`; `profilePhotoVersion` na lista de membros). A única
  exceção é a **exportação dos próprios dados**, que precisa ser um arquivo só
  (ver Privacidade).
- A versão é aleatória e não deriva do conteúdo: não serve para comparar fotos
  entre contas.

#### Por que no PostgreSQL (e não num bucket)

| Critério          | PostgreSQL (`bytea`)                                    | Armazenamento de objetos (S3/R2)                         |
| ----------------- | ------------------------------------------------------- | -------------------------------------------------------- |
| Autorização       | Na mesma consulta que confere o grupo em comum          | URL assinada ou proxy: mais uma peça para errar          |
| Exclusão de conta | `ON DELETE CASCADE`, na mesma transação                 | Apagar fora da transação; risco de objeto órfão          |
| Infra nova        | Nenhuma                                                 | Bucket, credenciais, CORS, ciclo de vida, custo separado |
| Backup            | Junto do banco (mesma retenção)                         | Política separada                                        |
| Custo por foto    | ≤ 128 KiB (teto do banco); medido 3,5–8 KiB (sintético) | Menor por GB, mas com custo fixo de operação             |
| Memória da API    | Uma foto por leitura (≤ 128 KiB)                        | Igual (se a API fizer proxy)                             |

Com a saída limitada a 128 KiB, o PostgreSQL é adequado. **Estimativa:** fotos
reais devem dar de 10 a 30 KiB depois da normalização (as imagens sintéticas
medidas deram de 3,5 a 7,6 KiB). Com 10 mil contas e todas com foto, seriam
~0,3 GB típico e 1,25 GiB no pior caso. Isso entra no backup do banco.
**Não foi provisionado nenhum serviço externo.** Se o volume crescer muito, a
troca para objetos é uma migração nova, sem mudar o contrato da API (o app só
conhece `GET /users/:id/profile-photo`).

### Processamento seguro (servidor)

Biblioteca: `sharp` 0.35 (libvips 8.18). A imagem pré-compilada para Alpine
(`@img/sharp-linuxmusl-x64`) está no lockfile. Toda imagem é processada no servidor; o
que o app manda é só uma sugestão:

1. **Limites antes de decodificar**: corpo ≤ 5 MiB (`bodyLimit` só desta rota;
   a autenticação roda em `onRequest`, então um corpo de 5 MiB de quem não está
   logado nem é lido). Lado ≤ 8192 px, ≥ 32 px, ≤ 24 MP
   (`limitInputPixels`). Isso protege contra bombas de descompressão.
2. **Formato pelo conteúdo**, nunca pela extensão ou pelo `Content-Type`:
   assinatura JPEG, PNG ou WebP (RIFF…WEBP). O formato declarado pela libvips
   tem que bater com a assinatura. SVG, GIF, HEIC, executáveis e qualquer outra
   coisa → 415.
3. **Animações recusadas**: WebP com mais de uma página e PNG com `acTL` (APNG)
   → 415.
4. **Decodificação estrita** (`failOn: "error"`), com tempo limite de 5 s.
   Arquivo corrompido → 422.
5. **Normalização**: corrige a orientação (EXIF), recorta 256×256 pelo centro,
   achata a transparência sobre fundo branco e converte para sRGB. Gera JPEG
   (mozjpeg) com qualidade decrescente (82 → 30) até caber em 128 KiB.
6. **Sem metadados**: a saída é verificada de novo e não pode ter EXIF, XMP ou
   ICC. GPS, câmera e autor da foto original nunca são gravados.
7. **Só a versão normalizada é guardada**; o original é descartado da memória.
8. **Concorrência**: `sharp.concurrency(1)`, cache da libvips desligado e um
   portão de processamento por processo (2 em paralelo, 4 na fila). Fila cheia
   → 503 `PROFILE_PHOTO_BUSY`, sem crescer memória.
9. **Taxa**: escrita 10/min por IP (com backoff), leitura 120/min.

Nada aqui detecta rosto, extrai características ou faz biometria.

### API

| Método e rota                        | Quem                                                  | Observações                                                         |
| ------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /me/profile-photo/capabilities` | Autenticado                                           | `{enabled, maxUploadBytes, outputSize, acceptedTypes}`              |
| `GET /me/profile-photo`              | A própria pessoa                                      | `image/jpeg`; 404 sem foto                                          |
| `PUT /me/profile-photo`              | A própria pessoa                                      | Corpo binário; `If-None-Match: *` (criar) ou `If-Match` (trocar)    |
| `DELETE /me/profile-photo`           | A própria pessoa                                      | `If-Match` opcional; idempotente; **funciona com a flag desligada** |
| `GET /users/:userId/profile-photo`   | A própria pessoa ou quem tem grupo em comum **agora** | Mesmo 404 para "sem acesso", "sem foto", "não existe" e id inválido |

- **Respostas**: `Cache-Control: private, no-store`, `ETag` forte e
  `Vary: Authorization`. O cliente manda `If-None-Match` e recebe 304 quando nada
  mudou.
- **Sem URL pública ou permanente** e sem caminho interno: a foto só sai por
  essas rotas, com token.
- **Concorrência otimista**: o `PUT` sem pré-condição → 428; com versão velha →
  412 `PROFILE_PHOTO_CONFLICT`. A escrita trava a linha de `users` (`FOR
UPDATE`), a mesma trava da exclusão de conta. Por isso:
  - dois envios simultâneos → exatamente um vence;
  - um envio atrasado, baseado numa versão já removida, **não recria** a foto;
  - um envio durante a exclusão de conta espera e falha (a conta não existe mais).
- **Auditoria**: `PROFILE_PHOTO_UPDATED` / `PROFILE_PHOTO_DELETED` pela outbox,
  sem metadados (nem versão, nem tamanho).

### Autorização

A leitura por outra pessoa é **revalidada a cada pedido**, numa só consulta:
existe um grupo em que as duas participam **hoje** (`group_memberships` dos
dois lados).

- Convite pendente **não** dá acesso.
- Quem saiu ou foi removido perde o acesso na hora. Continua vendo só se
  ainda divide **outro** grupo com a pessoa.
- A resposta é idêntica para "não divide grupo", "sem foto", "usuário
  inexistente" e "id inválido": não dá para enumerar contas nem descobrir de
  quais grupos alguém participa.
- A foto **não amplia nada**: ver a foto não dá acesso a localização, bateria,
  trajetos, alertas ou ao nome de outros grupos.
- O app só pede a foto de quem a tela **já mostra** (quem disparou o SOS, quem
  está no trajeto, membros do grupo aberto, quem confirmou o alerta).

### App

- **Cadastro**: depois de criar a conta, aparece uma etapa **opcional**
  ("Personalize seu perfil"). Ela só aparece se o servidor confirmar o recurso.
  A conta e a sessão já existem: pular ("Adicionar depois"), cancelar, ficar
  sem internet ou falhar o envio não muda nada. Uma notificação tocada tem
  prioridade sobre a etapa.
- **Meu perfil** (nova tela, Home → "Meu perfil" ou o avatar ao lado do "Olá"):
  adicionar, trocar, remover (com confirmação), cancelar, progresso do envio,
  erro em pt-BR e "Tentar novamente". Funciona para contas antigas.
- **Galeria**: o seletor de fotos do sistema (Android Photo Picker), **sem
  permissão de armazenamento**. **Câmera**: a permissão é pedida só no toque em
  "Tirar foto". Se for negada, a galeria continua disponível; se for negada de
  vez, aparece "Abrir configurações".
- Recorte 1:1 no próprio seletor; o app reduz para 512×512 JPEG antes de enviar
  (menos dados). O servidor reprocessa de qualquer forma.
- **Avatar** reutilizável: foto quando houver e puder ser vista; senão,
  iniciais sobre uma paleta com contraste AA (≥ 4,5:1, conferido em teste).
- **Onde aparece**: Home (a própria pessoa), Meu perfil, membros do grupo, quem
  disparou o SOS e quem confirmou o alerta, lista de alertas ativos, detalhes e
  lista de trajetos, detalhes e lista de check-ins.
  **Nunca** em notificação push nem na tela de bloqueio.

### Mapa

`LiveLocationMap` ganha a prop opcional `person`. É o mesmo mapa usado no SOS
comum, no SOS discreto, no trajeto e no trajeto multigrupos. Com ela, o
alfinete vira `AvatarMarker`:

- circular, com a foto ou as iniciais e `title` com o nome;
- borda pelo estado que já existia: vermelha (ativo) ou cinza (desatualizado);
- `tracksViewChanges` fica ligado só até a imagem ou as iniciais desenharem;
  depois o bitmap fica congelado. Ele é religado por um instante só quando a
  foto ou o estado mudam;
- **ponto novo de GPS só move o mesmo marcador** (mesma `key`): nada é recriado,
  baixado de novo ou recentralizado além do que já acontecia;
- o mapa e o primeiro ponto **não esperam a foto**: até ela chegar (ou se não
  vier), aparecem as iniciais;
- a imagem é desenhada no aparelho: o Google Maps recebe só o bitmap do
  marcador, nunca a URL nem os bytes da foto;
- precisão, trilha, "última atualização", Locais Seguros, destino e os demais
  marcadores continuam iguais. O payload do realtime e o serviço de localização
  em primeiro plano **não mudam**.

### Cache no app

`ProfilePhotoStore`, **só em memória**:

- **Por conta**: logout ou troca de conta limpa tudo, aborta downloads e
  incrementa uma "época". Uma resposta atrasada da conta anterior é descartada.
- **Sem disco**: as imagens viram `data:` URI em memória. Nada vai para arquivo,
  AsyncStorage ou cache HTTP (o servidor também manda `no-store`).
- **Limites**: 40 pessoas e 6 MiB estimados (LRU); 3 downloads simultâneos; no
  máximo um pedido por pessoa de cada vez.
- **Revalidação**: depois de 2 min a foto continua na tela e é conferida em
  segundo plano (304 barato). Depois de 10 min sem conseguir reconfirmar
  (offline, erro), **sai** e voltam as iniciais.
- **Perda de acesso**: um 404 tira a foto na hora. O evento
  `GROUP_MEMBERSHIP_CHANGED` e a reconexão do realtime forçam reconfirmar tudo.
- **Geração por pessoa**: trocar ou remover a própria foto invalida downloads
  ainda em andamento. Uma resposta antiga nunca recria uma foto removida nem
  desfaz uma troca.
- Uma dica antiga ("sem foto" na lista de membros) não apaga uma foto mais nova
  já em cache: só força reconfirmar com o servidor.
- Falha de rede ou 5xx: espera 30 s antes de tentar de novo (sem rajadas).

### Flag `PROFILE_PHOTOS_ENABLED` (padrão `false`)

| Ligada                             | Desligada                                                             |
| ---------------------------------- | --------------------------------------------------------------------- |
| Envio, leitura e etapa no cadastro | `PUT` e `GET` → 404 `PROFILE_PHOTOS_UNAVAILABLE`; app só com iniciais |
| `capabilities.enabled = true`      | `capabilities.enabled = false`; a etapa do cadastro não aparece       |
| —                                  | `DELETE` **continua funcionando** (a pessoa sempre pode apagar)       |
| —                                  | Nada é apagado: religar devolve as fotos existentes                   |
| —                                  | `/me` continua mostrando o resumo (`version`), sem a imagem           |

Cadastro, login, SOS, trajetos e as outras flags (`SOS_ESCALATION_ENABLED`,
`ACTIVITY_DEVICE_STATUS_ENABLED`, `MULTI_GROUP_JOURNEYS_ENABLED`) não dependem
desta.

### Compatibilidade

- O app publicado (0.1.0, versionCode 6) não conhece as rotas novas. As
  respostas antigas só ganharam campos opcionais (`profilePhoto`,
  `profilePhotoVersion`), sem imagem. Coberto em E2E com a flag ligada e
  desligada.
- O app novo contra uma API antiga: `capabilities` dá 404, o recurso fica
  desligado e aparecem só as iniciais.
- Versão do app inalterada: 0.1.0 (6).

### Permissões Android

- **`CAMERA`** sai de `blockedPermissions`. A biblioteca a declara e o app a
  pede **só** no toque em "Tirar foto".
- Continuam bloqueadas: `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`,
  `RECORD_AUDIO` (`microphonePermission: false` no plugin) e
  `ACCESS_BACKGROUND_LOCATION`. Não há `READ_MEDIA_IMAGES`.
- Bibliotecas: `expo-image-picker` ~57.0.22 e `expo-image-manipulator` ~57.0.23
  (SDK 57, sem atualização de SDK).

## Privacidade

- Foto **opcional**; sem foto, nada muda.
- **Exportação** (`GET /me/privacy/export`): inclui a própria foto normalizada
  (`profilePhoto: {mediaType, width, height, byteSize, createdAt, updatedAt,
encoding: "base64", data}`), já sem EXIF. É o único lugar com Base64, para
  manter o arquivo auto-contido.
- **Exclusão de conta**: a foto é apagada junto (cascade), e a prévia da exclusão
  informa `profilePhoto: true`. Backups seguem a retenção do banco: não
  prometemos remoção instantânea das cópias de backup.
- **Logs, auditoria, métricas e erros** nunca têm bytes, Base64, EXIF, nome do
  arquivo ou versão. Isso é coberto por teste de redação de logs.
- **O que não dá para desfazer**: quem já viu a foto pode ter feito uma captura
  de tela ou uma cópia. Remover a foto ou sair do grupo impede **novas**
  leituras pelo app, mas não apaga cópias feitas por outras pessoas. O app diz
  isso na tela de edição.
- **Data Safety / política**: muda a declaração. "Fotos" passa a ser coletada,
  opcional, armazenada no servidor, visível aos grupos de confiança e apagável
  pela pessoa. Ver `docs/release/store-disclosure-inputs.md` e
  `privacy-policy-inputs.md`. **Nada foi publicado.**

## Alternativas descartadas

- **Coluna em `users`**: carregaria bytes em toda leitura de usuário e
  misturaria a foto com credenciais.
- **Base64 em JSON das listas**: payloads 30× maiores e realtime inchado.
- **URL pública ou assinada de longa duração**: impossível revogar quando
  alguém sai do grupo.
- **Cache em disco no app**: deixaria fotos de terceiros no aparelho depois do
  logout ou da perda de acesso.
- **Foto na notificação push**: expõe a pessoa na tela de bloqueio e contraria
  a discrição do SOS discreto.

## Consequências

- O backup do banco cresce até 128 KiB por pessoa com foto (estimativa típica:
  10 a 30 KiB).
- A API usa CPU no envio (10 a 80 ms medidos para 4 MP), limitada pelo portão
  de processamento.
- Uma nova permissão (câmera) aparece no Android, pedida só sob demanda.
- Riscos residuais em `docs/security/threat-model.md` (seção Foto de perfil).

## Adendo (missão 05.03) — marcador do mapa desenhado em bitmap

**Problema.** No Samsung S26 (Android 16, Fabric) a foto aparecia nos detalhes
do trajeto, mas o marcador do mapa mostrava só o anel. O react-native-maps
1.27.2 transforma a view filha do `Marker` em bitmap por **captura**
(`MapMarker.createDrawable`), refeita só enquanto um contador interno de
quadros está ativo. A foto decodifica depois dessa janela. Os PRs #89
(`tracksViewChanges` com prazo) e #90 (`redraw()` explícito) continuaram
dependendo dessa captura e não resolveram no aparelho.

**Decisão.** No Android, o marcador deixa de ter filhos. Um módulo Expo local
(`apps/mobile/modules/avatar-marker`, Kotlin) desenha o marcador inteiro em um
`Bitmap` e devolve um PNG como `data:` URI, passado na prop `image`. Nesse
caminho a biblioteca chama `BitmapDescriptorFactory.fromBitmap` sobre o PNG
decodificado, sem captura de view e sem corrida com o desenho da foto.

- **Desenho:** fundo transparente, anel de estado (vermelho ativo / cinza
  desatualizado), foto em corte central recortada no círculo ou iniciais sobre
  a cor da pessoa. Tamanho em **pixels reais**: dp × densidade da tela.
- **Entrada:** o mesmo `data:` URI já autorizado e em memória (ADR 0022). Nada
  novo é baixado e a URL da foto nunca chega ao Google Maps.
- **Sem disco:** a saída também é um `data:` URI em memória. O Fresco não usa
  cache em disco para `data:`. Os PNGs saem da memória (cache JS e cache de
  memória do Fresco, `evictFromMemoryCache`) quando:
  - a pessoa troca ou remove a foto;
  - o acesso cai: 404, grupo, expiração do prazo máximo ou recurso desligado;
  - há logout ou troca de conta.
- **Nunca mostra foto antiga:** se a foto mudou, o marcador fica invisível
  (`opacity: 0`) até o PNG novo ficar pronto. A coordenada continua sendo
  atualizada no MESMO marcador.
- **Custo:** um desenho por combinação (pessoa, foto, borda, densidade). Pontos
  novos de GPS não redesenham nem baixam nada. O cache tem no máximo 24
  entradas.
- **Fallback:** sem o módulo (iOS, web, testes, build antigo) ou se o desenho
  nativo falhar, volta o marcador por views anterior. O marcador nunca some.

**Limite honesto.** Os testes JavaScript simulam o módulo nativo. O defeito só
é considerado resolvido depois da homologação física no S26 com um build que
contenha o módulo.
