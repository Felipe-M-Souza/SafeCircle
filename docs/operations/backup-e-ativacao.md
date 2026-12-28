# Backups manuais e ativação de funcionalidades (Railway Hobby)

Estado em 2026-12-28. Aprovado pelo responsável na Estabilização 04.12.

## 1. Backup manual periódico

O plano Hobby do Railway não faz backup agendado do PostgreSQL. Até mudar de
plano, o backup é manual.

### Quando

| Gatilho                                                       | Obrigatório |
| ------------------------------------------------------------- | ----------- |
| Toda semana (sugestão: segunda-feira)                         | sim         |
| Imediatamente antes de qualquer deploy da API                 | sim         |
| Imediatamente antes de qualquer migration em produção         | sim         |
| Antes de mudar variáveis que afetem dados (flags, retenção)   | sim         |
| Depois de rodadas relevantes de teste com pessoas e aparelhos | sim         |

### Como

O roteiro de backup e ensaio (`safecircle-backup-ensaio.sh`, branch
`chore/ensaio-backup-compat-pg18`) faz:

- abre a sessão na origem em **somente leitura**, depois de o contêiner confirmar
  projeto, ambiente e serviço;
- gera `pg_dump -Fc` e grava o SHA-256 ao lado (`.sha256`);
- **restaura numa cópia isolada** (Docker sem rede, dados em memória) e compara
  as contagens de todas as tabelas com a origem;
- grava em `%USERPROFILE%\safecircle-backup-privado\AAAAMMDD-HHMMSS\`, pasta fora
  do OneDrive e de qualquer repositório, acessível só pelo usuário dono.

Um backup só conta se a restauração isolada passou.

### Retenção

- Os 4 backups semanais mais recentes.
- O backup de antes de cada migration, até a migration seguinte estar estável.
- 1 backup por mês, durante 6 meses.
- **Nunca** apagar um backup sem autorização explícita. A rotação é decidida
  pelo responsável, não automatizada.

### Registro

Cada backup tem um `relatorio.txt` (sem dados pessoais): data, versão do
PostgreSQL, tamanho, SHA-256, contagens e resultado da restauração. Só esse
arquivo pode ser compartilhado. O dump tem dados pessoais.

## 2. Cópia adicional criptografada (sem serviços externos)

Objetivo: sobreviver à perda ou ao roubo do computador, sem mandar dados a
terceiros.

1. **Cifrar no próprio computador**, com GnuPG (já instalado com o Git for
   Windows), cifra simétrica AES-256:

   ```bash
   gpg --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 \
       --s2k-count 65011712 --output safecircle-producao.dump.gpg \
       safecircle-producao.dump
   sha256sum safecircle-producao.dump.gpg > safecircle-producao.dump.gpg.sha256
   ```

   A senha é digitada na janela do próprio GnuPG. Nunca vai para a linha de
   comando, arquivo, script ou conversa.

2. **Senha** forte (frase longa), guardada no gerenciador de senhas do
   responsável. Uma cópia em papel lacrado é opcional. Sem a senha, o backup
   cifrado não serve para nada.
3. **Destino**: um pendrive ou HD externo **dedicado**, de preferência também
   protegido com BitLocker To Go, guardado fora do computador. Ele só é
   conectado para gravar ou conferir.
4. **Conferência mensal**: copiar o `.gpg` de volta, conferir o SHA-256,
   decifrar numa pasta temporária, restaurar na cópia isolada e apagar a pasta
   temporária com segurança.
5. **Nuvem**: só com autorização explícita, e só o arquivo `.gpg` já cifrado
   localmente. Nunca o dump em claro.

## 3. Funcionalidades desligadas

Todas continuam **desligadas** em produção. Nenhuma variável existe hoje no
serviço, e o padrão do código é `false`.

| Variável                         | Recurso                   | ADR  |
| -------------------------------- | ------------------------- | ---- |
| `PROFILE_PHOTOS_ENABLED`         | Foto de perfil            | 0022 |
| `SOS_ESCALATION_ENABLED`         | Reforço automático de SOS | 0019 |
| `ACTIVITY_DEVICE_STATUS_ENABLED` | Bateria e conectividade   | 0020 |
| `MULTI_GROUP_JOURNEYS_ENABLED`   | Trajeto com vários grupos | 0021 |

**Pendência registrada:** o trajeto com vários grupos **ainda não foi testado**
com a flag ligada em nenhum ambiente de produção ou de homologação física. A
validação pós-deploy da Estabilização 04.10 usou trajetos de um grupo só.

### Regras para a ativação

- **Uma por vez**, cada uma com a própria autorização, o próprio backup prévio e
  uma janela de observação de 24 h antes da próxima.
- Ligar exige criar a variável no serviço `api` e fazer redeploy. O Railway
  aplica a mudança de variável com um novo deploy.
- **Rollback**: voltar a variável para `false` e reiniciar. Foto de perfil,
  reforço de SOS e trajeto com vários grupos não apagam dados ao serem
  desligados.
- **Exceção, bateria e conectividade:** desligar
  `ACTIVITY_DEVICE_STATUS_ENABLED` com compartilhamentos ativos faz a varredura
  da subida encerrá-los como `DISABLED` e apagar a última amostra de cada um.
  Religar **não** restaura as amostras nem reativa os compartilhamentos: cada
  pessoa precisa ativar o compartilhamento de novo (ADR 0020 §12 e runbook
  §17.2). Avise as pessoas antes de desligar.
- Antes de ligar: backup, `/health` e `/ready` OK, e nenhum SOS ativo.

### Ordem sugerida e testes obrigatórios

1. **Trajeto com vários grupos** (`MULTI_GROUP_JOURNEYS_ENABLED`). Menor risco:
   só controla **criar** trajeto com mais de um grupo.
   - Testes: E2E multigrupos; dois aparelhos, cada um em um grupo diferente,
     recebendo o mesmo trajeto; remover um grupo no meio; atraso dispara push
     para todos os grupos; app 0.1.0 (6) continua lendo o trajeto.
2. **Foto de perfil** (`PROFILE_PHOTOS_ENABLED`). Só junto com um AAB que tenha
   a tela de foto e com a Data Safety atualizada na Play.
   - Testes: envio pelo app novo; leitura por membro do grupo; fora do grupo
     recebe 404; remoção; exportação e exclusão de conta; memória da API durante
     o processamento.
3. **Bateria e conectividade** (`ACTIVITY_DEVICE_STATUS_ENABLED`). Só com o app
   novo e depois de teste em aparelho real.
   - Testes: consentimento e revogação; amostras a cada 30 s em primeiro plano;
     desatualizado após 120 s; retenção de 24 h; desligar a flag encerra os
     compartilhamentos.
4. **Reforço de SOS** (`SOS_ESCALATION_ENABLED`). **Por último**: depende de
   push homologado fisicamente, inclusive recibos.
   - Testes: dois aparelhos; reforços em 30, 60 e 120 s sem confirmação;
     confirmar interrompe os reforços; desligar no meio para os pendentes sem
     envio; nenhuma duplicidade.
