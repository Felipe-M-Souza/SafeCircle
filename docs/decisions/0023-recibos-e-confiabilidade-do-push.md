# ADR 0023 — Recibos e confiabilidade do push

- Status: proposto
- Data: 2026-12-27

## Contexto

A Expo responde ao envio com um **ticket**, que só diz que ela aceitou a
mensagem. O resultado do FCM/APNs vem depois, no **recibo**. O backend descartava
o id do ticket e registrava "enviado". Uma credencial do FCM inválida, por
exemplo, só aparece no recibo: um SOS poderia não chegar a ninguém e constar
como sucesso.

Além disso, a Expo recusa a requisição **inteira** quando ela mistura tokens de
projetos diferentes. O app mudou de projeto EAS em 2026-12-15. Um único token
antigo ainda ativo em um grupo bloquearia o aviso para todos os membros.

## Decisão

1. **Quatro estados**, na tabela `push_deliveries`: `ACCEPTED` (Expo aceitou),
   `PROVIDER_ACCEPTED` (FCM/APNs aceitou), `FAILED` e `UNKNOWN` (o recibo nunca
   apareceu). Nenhum deles prova que o aparelho mostrou a notificação.
2. **Consulta assíncrona dos recibos**: 30 s após o envio e, sem recibo, depois
   de 2 min, 15 min, 1 h e a cada 6 h, com a última consulta em 23 h (a Expo
   apaga o recibo em 24 h). O estado vive no banco e
   sobrevive a restart.
3. **Projetos misturados**: o lote é separado pelos `details` da resposta ou, sem
   eles, dividido ao meio até isolar os grupos. Como a requisição recusada não
   envia nada, reenviar as partes não duplica.
4. **Repetição sem duplicar**: `push_deliveries` é única por evento e token. Em
   sucesso parcial, a outbox repete o evento só para quem falhou, com o backoff e
   o limite já existentes (8 tentativas ou 20 minutos).
5. **Token inválido no recibo** desativa o aparelho, desde que ele ainda use o
   mesmo token do envio.
6. **Erro de credencial** gera log `push_credentials_rejected` e a métrica
   `safecircle_push_credential_errors_total`.

O SOS não muda: ele é gravado antes, e nada do push desfaz o alerta.

## Limites

- **Recibo com erro não reenvia.** Ele pode sair depois da validade do aviso, e
  repetir um SOS antigo confunde. O erro alerta o plantão.
- **O reforço de SOS (ADR 0019) não repete em sucesso parcial**: a etapa seguinte
  cobre quem falhou.
- **A duplicidade ainda é possível** se o processo cair entre a Expo aceitar e o
  registro ser gravado (at-least-once, ADR 0011).
- Se o registro da entrega falhar, o evento não é repetido e não há recibo: a
  falha vira log `push_delivery_record_failed`.

## Privacidade

`push_deliveries` guarda ids, a impressão digital truncada do token e códigos
curtos. Nunca o token, o texto do aviso ou a localização. A linha some com o
aparelho e a conta, e em 30 dias por retenção.

## Implantação

A migration `0017_push_deliveries` só cria tabela e tipo novos. O container
aplica migrations ao iniciar: **o deploy desta versão executa a migration**.
Voltar para a versão anterior é seguro com a tabela já criada.
