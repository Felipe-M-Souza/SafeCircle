# ADR 0016 — Prazos por duração, calculados pelo servidor

Status: aceito — 2026-12-16
Estende: ADR 0008 (check-in) e ADR 0009 (trajeto) — seções de prazo e idempotência

## Problema

Trajeto e check-in eram criados com um horário **absoluto** calculado no
aparelho (`expectedArrivalAt` / `dueAt`) e validado pelo servidor contra o
próprio relógio com mínimo estrito (10 min / 5 min). Escolher exatamente o
mínimo sempre ficava na borda: qualquer atraso entre o cálculo no aparelho e a
chegada da requisição (leitura da confirmação, rede, relógio do aparelho
diferente do servidor) fazia "10 minutos" virar 9 min 59 s no servidor e ser
recusado. Margens no cliente (RC 2: +15 s) só deslocam a borda.

## Decisão

1. O cliente envia a **intenção**: `durationMinutes` (inteiro).
   - Trajeto: 10..1440. Check-in: 5..1440.
   - Decimais, string, zero, ausente → `400 VALIDATION_ERROR` (mensagens pt-BR,
     `details[].path = "durationMinutes"`).
2. O servidor calcula o prazo com o próprio relógio, no instante em que aceita:
   `expectedArrivalAt` / `dueAt = now() + durationMinutes`. `10` é sempre
   exatamente 10 min a partir do servidor; não existe mais borda de relógio.
3. As respostas continuam com os campos absolutos (`expectedArrivalAt`,
   `dueAt`). O app usa o valor devolvido no contador.
4. **Compatibilidade legada (RC):** clientes antigos (APK v1–v3) continuam
   enviando o horário absoluto e continuam aceitos com a validação antiga
   (`validateExpectedArrival` / `validateDueAt`, mesmos códigos de erro).
   Exatamente um dos dois campos: ambos ou nenhum → `400 VALIDATION_ERROR`.
   Os validadores legados não são removidos nesta RC.
5. **Idempotência pela intenção lógica.** O hash da requisição usa:
   - trajeto: `groupId`, `destinationLabel`, `durationMinutes`,
     `liveLocationEnabled`;
   - check-in: `groupId`, `durationMinutes`.

   Nunca um horário calculado pelo servidor: um retry com a mesma chave depois
   de minutos devolve o MESMO recurso (mesmo id, mesmo prazo original). Mesma
   chave com duração diferente → `409 IDEMPOTENCY_KEY_REUSED`. O caminho
   legado mantém o hash antigo (com o horário absoluto).

## Mobile

- As telas enviam só `durationMinutes`; saíram a margem de 15 s, o cálculo
  absoluto e o horário congelado por tentativa.
- A confirmação mostra um horário **estimado** ("até cerca de 10:42" +
  "Horário estimado: o prazo começa a contar quando … é criado.").
- A `Idempotency-Key` é reaproveitada enquanto a intenção (grupo, destino,
  duração, localização) não muda e o erro anterior foi de rede; muda quando o
  formulário muda ou o servidor responde com erro definitivo.

## Consequências

- O mínimo deixa de depender do relógio do aparelho e da latência.
- O prazo real pode ser alguns segundos **posterior** à estimativa mostrada
  (ele começa a contar na criação), nunca anterior ao mínimo.
- Remover o caminho legado exige que nenhum APK ≤ v3 esteja em uso; fica para
  depois da RC.

## Testes

- `apps/api/tests/journeys.test.ts`, `checkins.test.ts`: limites (9/10/11/1440/1441/10.5
  e 4/5/6/1440/1441/5.5), prazo exato com relógio controlado, replay, 409,
  legado.
- `apps/api/e2e/journey.e2e.ts`, `checkin.e2e.ts`: `durationMinutes` = 10 / 5
  aceitos e vencimento pelo scheduler real sem sleep.
- `NewJourneyScreen.test.tsx`, `NewCheckinScreen.test.tsx`: payload exato,
  estimativa, retry com a mesma chave.
