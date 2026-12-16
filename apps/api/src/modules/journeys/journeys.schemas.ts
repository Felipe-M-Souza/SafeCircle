import { z } from "zod";

/**
 * Validação do Trajeto Seguro (Phase 8).
 *
 * Prazo (RC, 2026-12-16): o cliente envia `durationMinutes` (10..1440) e o
 * SERVIDOR calcula `expectedArrivalAt = agora + duração`, com o próprio relógio.
 * O campo absoluto `expectedArrivalAt` continua aceito para clientes antigos
 * (validado no serviço contra o relógio do servidor). Exatamente um dos dois.
 * A resposta continua expondo `expectedArrivalAt` absoluto.
 *
 * O destino é textual e opcional (sem coordenada, sem geocoding).
 */
export const journeyStatusValues = ["ACTIVE", "ARRIVED", "CANCELLED", "OVERDUE"] as const;

/** Tamanho máximo razoável do rótulo de destino (ex.: "Casa", "Rodoviária"). */
export const DESTINATION_LABEL_MAX_LENGTH = 120;

export const JOURNEY_MIN_DURATION_MINUTES = 10;
export const JOURNEY_MAX_DURATION_MINUTES = 24 * 60;

export const createJourneySchema = z
  .object({
    groupId: z.string().uuid("Grupo inválido."),
    destinationLabel: z
      .string()
      .trim()
      .max(DESTINATION_LABEL_MAX_LENGTH, "Destino muito longo.")
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    durationMinutes: z
      .number({ message: "Duração inválida." })
      .int("A duração do trajeto precisa ser um número inteiro de minutos.")
      .min(JOURNEY_MIN_DURATION_MINUTES, "O prazo mínimo do trajeto é de 10 minutos.")
      .max(JOURNEY_MAX_DURATION_MINUTES, "O prazo máximo do trajeto é de 24 horas.")
      .optional(),
    /** Legado (clientes antigos): horário absoluto ISO/UTC. */
    expectedArrivalAt: z.iso
      .datetime({ offset: true, message: "Horário de chegada inválido." })
      .optional(),
    /**
     * Locais Seguros v1 (ADR 0017): destino = um Local Seguro DO PRÓPRIO
     * usuário. O servidor tira um snapshot (nome, área) na criação. Exclui
     * `destinationLabel` (texto livre): um ou outro, ou nenhum.
     */
    destinationSafePlaceId: z.string().uuid("Local Seguro inválido.").optional(),
    liveLocationEnabled: z.boolean().optional().default(false),
  })
  .superRefine((value, ctx) => {
    if (value.destinationSafePlaceId !== undefined && value.destinationLabel !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["destinationSafePlaceId"],
        message: "Escolha um Local Seguro ou digite o destino, não ambos.",
      });
    }
    const hasDuration = value.durationMinutes !== undefined;
    const hasAbsolute = value.expectedArrivalAt !== undefined;
    if (hasDuration === hasAbsolute) {
      ctx.addIssue({
        code: "custom",
        path: ["durationMinutes"],
        message:
          "Informe a duração do trajeto (durationMinutes) ou o horário de chegada, não ambos.",
      });
    }
  });

export const listJourneysQuerySchema = z.object({
  status: z.enum(journeyStatusValues).optional(),
});

/** Duração mínima e máxima do prazo, contadas a partir do relógio do servidor. */
export const JOURNEY_MIN_DURATION_MS = JOURNEY_MIN_DURATION_MINUTES * 60 * 1000;
export const JOURNEY_MAX_DURATION_MS = JOURNEY_MAX_DURATION_MINUTES * 60 * 1000;

export type CreateJourneyInput = z.infer<typeof createJourneySchema>;
export type ListJourneysQuery = z.infer<typeof listJourneysQuerySchema>;
