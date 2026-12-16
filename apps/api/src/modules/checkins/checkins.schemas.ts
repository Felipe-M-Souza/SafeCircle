import { z } from "zod";

/**
 * Validação do Check-in de Segurança (Phase 7).
 *
 * Prazo (RC, 2026-12-16): o cliente envia `durationMinutes` (5..1440) e o
 * SERVIDOR calcula `dueAt = agora + duração`, com o próprio relógio. O campo
 * absoluto `dueAt` continua aceito para clientes antigos (validado no serviço).
 * Exatamente um dos dois. A resposta continua expondo `dueAt` absoluto.
 */
export const checkinStatusValues = ["ACTIVE", "SAFE", "CANCELLED", "OVERDUE"] as const;

export const CHECKIN_MIN_DURATION_MINUTES = 5;
export const CHECKIN_MAX_DURATION_MINUTES = 24 * 60;

export const createCheckinSchema = z
  .object({
    groupId: z.string().uuid("Grupo inválido."),
    durationMinutes: z
      .number({ message: "Duração inválida." })
      .int("A duração do check-in precisa ser um número inteiro de minutos.")
      .min(CHECKIN_MIN_DURATION_MINUTES, "O prazo mínimo do check-in é de 5 minutos.")
      .max(CHECKIN_MAX_DURATION_MINUTES, "O prazo máximo do check-in é de 24 horas.")
      .optional(),
    /** Legado (clientes antigos): prazo absoluto ISO/UTC. */
    dueAt: z.iso.datetime({ offset: true, message: "Prazo inválido." }).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.durationMinutes !== undefined) === (value.dueAt !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["durationMinutes"],
        message: "Informe a duração do check-in (durationMinutes) ou o prazo, não ambos.",
      });
    }
  });

export const listCheckinsQuerySchema = z.object({
  status: z.enum(checkinStatusValues).optional(),
});

/** Duração mínima e máxima do prazo, contadas a partir do relógio do servidor. */
export const CHECKIN_MIN_DURATION_MS = CHECKIN_MIN_DURATION_MINUTES * 60 * 1000;
export const CHECKIN_MAX_DURATION_MS = CHECKIN_MAX_DURATION_MINUTES * 60 * 1000;

export type CreateCheckinInput = z.infer<typeof createCheckinSchema>;
export type ListCheckinsQuery = z.infer<typeof listCheckinsQuerySchema>;
