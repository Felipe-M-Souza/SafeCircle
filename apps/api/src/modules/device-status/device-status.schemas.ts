import { z } from "zod";

/**
 * Validação do status de bateria e conectividade (ADR 0020).
 *
 * Objetos **estritos**: qualquer campo fora da lista (rede, operadora, IP,
 * identificador de hardware, histórico) é recusado com VALIDATION_ERROR, em
 * vez de ser ignorado em silêncio. `z.number()` já rejeita NaN, Infinity e
 * strings.
 */

export const chargingStateValues = ["CHARGING", "FULL", "NOT_CHARGING", "UNKNOWN"] as const;

export const startDeviceStatusSchema = z
  .strictObject({
    /**
     * Troca explícita de aparelho: encerra o compartilhamento de outra origem
     * (outro aparelho da mesma conta) e passa a aceitar só este.
     */
    replaceOtherSource: z.boolean().optional(),
    /**
     * Retomada automática: só RESTAURA este compartilhamento se ele ainda
     * estiver ativo para a sessão e a conta atuais. Nunca cria nem troca
     * aparelho; senão 409 DEVICE_STATUS_NOT_RESTORABLE. Criar exige pedido
     * explícito (sem este campo).
     */
    restoreShareId: z.string().uuid("Compartilhamento inválido.").optional(),
  })
  .refine((value) => !(value.restoreShareId && value.replaceOtherSource), {
    message: "Restaurar não troca de aparelho.",
    path: ["restoreShareId"],
  });

export const deviceStatusSampleSchema = z.strictObject({
  shareId: z.string().uuid("Compartilhamento inválido."),
  /** Cresce a cada amostra do mesmo compartilhamento; ordem e anti-replay. */
  sequence: z
    .number()
    .int("Sequência inválida.")
    .min(1, "Sequência inválida.")
    .max(2_000_000_000, "Sequência inválida."),
  /** Nulo quando o sistema não informa o nível (leitura indisponível). */
  batteryLevel: z
    .number()
    .int("Nível de bateria inválido.")
    .min(0, "Nível de bateria inválido.")
    .max(100, "Nível de bateria inválido.")
    .nullable(),
  chargingState: z.enum(chargingStateValues, { message: "Estado de carregamento inválido." }),
  /** Instante da leitura, já corrigido pelo relógio do servidor no app. */
  capturedAt: z.iso.datetime({ offset: true, message: "Data de captura inválida." }),
});

export const stopDeviceStatusSchema = z.strictObject({
  /** Opcional: quando presente, só encerra se ainda for este compartilhamento. */
  shareId: z.string().uuid("Compartilhamento inválido.").optional(),
});

/**
 * Revogação do aparelho inteiro. Sem corpo: a sessão atual. Reenviada depois de
 * reiniciar o app, traz a sessão de origem e o instante da revogação, para nunca
 * alcançar outra sessão nem compartilhamentos autorizados depois dela.
 */
export const stopDeviceStatusForDeviceSchema = z
  .strictObject({
    sourceSessionId: z.string().uuid("Sessão inválida.").optional(),
    startedBefore: z.iso.datetime({ offset: true, message: "Data inválida." }).optional(),
    /**
     * Revogação de compartilhamentos específicos (reenvio do registro durável
     * do app). Não depende de acesso ao grupo: vale só para compartilhamentos
     * do próprio usuário e responde, por item, o desfecho autoritativo.
     */
    shareIds: z
      .array(z.string().uuid("Compartilhamento inválido."))
      .min(1, "Informe ao menos um compartilhamento.")
      .max(50, "No máximo 50 compartilhamentos por pedido.")
      .optional(),
    /** Conta que registrou a revogação: diferente da autenticada → 409. */
    ownerUserId: z.string().uuid("Conta inválida.").optional(),
  })
  .refine((value) => !value.shareIds || (!value.sourceSessionId && !value.startedBefore), {
    message: "Use shareIds OU sourceSessionId/startedBefore.",
    path: ["shareIds"],
  });

export type StopDeviceStatusForDeviceInput = z.infer<typeof stopDeviceStatusForDeviceSchema>;
export type ChargingStateValue = (typeof chargingStateValues)[number];
export type StartDeviceStatusInput = z.infer<typeof startDeviceStatusSchema>;
export type DeviceStatusSampleInput = z.infer<typeof deviceStatusSampleSchema>;
export type StopDeviceStatusInput = z.infer<typeof stopDeviceStatusSchema>;
