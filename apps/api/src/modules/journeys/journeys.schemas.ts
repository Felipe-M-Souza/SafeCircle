import { z } from "zod";
import { JOURNEY_TRANSPORT_MODES } from "../../infrastructure/database/schema.js";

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
 *
 * Grupos (multigrupos — ADR 0021): `groupIds` (1..JOURNEY_MAX_GROUPS) ou o
 * legado `groupId` (clientes até 0.1.0/6). Exatamente um dos dois. Repetições
 * em `groupIds` são normalizadas (o mesmo grupo vale uma vez).
 */
export const journeyStatusValues = ["ACTIVE", "ARRIVED", "CANCELLED", "OVERDUE"] as const;

/** Tamanho máximo razoável do rótulo de destino (ex.: "Casa", "Rodoviária"). */
export const DESTINATION_LABEL_MAX_LENGTH = 120;

export const JOURNEY_MIN_DURATION_MINUTES = 10;
export const JOURNEY_MAX_DURATION_MINUTES = 24 * 60;

/** Máximo de grupos distintos com quem UM trajeto é compartilhado. */
export const JOURNEY_MAX_GROUPS = 10;

export const createJourneySchema = z
  .object({
    /** Legado: um único grupo. */
    groupId: z.string().uuid("Grupo inválido.").optional(),
    /** Multigrupos (ADR 0021): um ou mais grupos de que o usuário é membro. */
    groupIds: z
      .array(z.string().uuid("Grupo inválido."), { message: "Grupos inválidos." })
      .min(1, "Escolha pelo menos um grupo.")
      .max(JOURNEY_MAX_GROUPS, `Escolha no máximo ${JOURNEY_MAX_GROUPS} grupos.`)
      .optional(),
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
    /**
     * Trajeto Seguro 2.0 (missão 05.03): meio de transporte OPCIONAL. Clientes
     * antigos não enviam; API antiga ignora (objeto não estrito).
     */
    transportMode: z
      .enum(JOURNEY_TRANSPORT_MODES, { message: "Meio de transporte inválido." })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.groupId === undefined) === (value.groupIds === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["groupIds"],
        message: "Informe os grupos do trajeto (groupIds) ou o grupo (groupId), não ambos.",
      });
    }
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

/**
 * Grupos distintos do pedido, na ordem em que vieram (o primeiro é o grupo
 * principal). Repetições valem uma vez.
 */
export function normalizeJourneyGroupIds(input: CreateJourneyInput): string[] {
  const raw = input.groupIds ?? (input.groupId ? [input.groupId] : []);
  return [...new Set(raw.map((id) => id.toLowerCase()))];
}
export type ListJourneysQuery = z.infer<typeof listJourneysQuerySchema>;
