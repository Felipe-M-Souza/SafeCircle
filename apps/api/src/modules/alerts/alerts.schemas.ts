import { z } from "zod";

/**
 * Schemas de validação do Alerta de Emergência (Phase 3).
 * O backend é a validação autoritativa; o cliente nunca é confiado.
 */

export const alertStatusValues = ["ACTIVE", "RESOLVED", "CANCELLED"] as const;

/**
 * SOS discreto v1 (ADR 0018): forma de acionamento do MESMO alerta.
 * Só estes dois valores são aceitos; qualquer outra string → VALIDATION_ERROR.
 */
export const alertActivationModeValues = ["STANDARD", "DISCREET"] as const;

/** Snapshot opcional de localização capturado no início do alerta. */
export const alertLocationInputSchema = z.object({
  latitude: z.number().min(-90, "Latitude inválida.").max(90, "Latitude inválida."),
  longitude: z.number().min(-180, "Longitude inválida.").max(180, "Longitude inválida."),
  accuracy: z.number().nonnegative("Precisão inválida.").optional(),
  capturedAt: z.iso.datetime({ offset: true, message: "Data de captura inválida." }).optional(),
});

export const createAlertSchema = z.object({
  groupId: z.string().uuid("Grupo inválido."),
  // `location` é opcional: a falta de GPS nunca impede o pedido de ajuda.
  location: alertLocationInputSchema.nullish(),
  // Clientes antigos não enviam o campo: o pedido vale como STANDARD.
  activationMode: z
    .enum(alertActivationModeValues, { message: "Modo de acionamento inválido." })
    .default("STANDARD"),
});

export const listAlertsQuerySchema = z.object({
  // Por padrão a listagem retorna apenas alertas ACTIVE.
  status: z.enum(alertStatusValues).optional(),
});

// Phase 5 — acknowledgements
export const acknowledgementTypeValues = [
  "SEEN",
  "ACKNOWLEDGED",
  "GOING_TO_HELP",
  "EMERGENCY_SERVICES_CONTACTED",
] as const;

export const setAcknowledgementSchema = z.object({
  type: z.enum(acknowledgementTypeValues),
  /**
   * ADR 0019: `true` quando a pessoa tocou no botão (VI O ALERTA). O "visto"
   * automático ao abrir a tela não envia o campo. Apps antigos também não.
   */
  explicit: z.boolean().optional(),
});

export type SetAcknowledgementInput = z.infer<typeof setAcknowledgementSchema>;

// Phase 6 — Localização ao Vivo
/**
 * Ponto de localização ao vivo. `z.number()` já rejeita NaN/Infinity e strings.
 * `capturedAt` vem do aparelho (validado também contra datas absurdas no serviço);
 * `createdAt` do servidor é a referência operacional.
 */
export const liveLocationUpdateSchema = z.object({
  clientUpdateId: z.string().uuid("Identificador de atualização inválido."),
  latitude: z.number().min(-90, "Latitude inválida.").max(90, "Latitude inválida."),
  longitude: z.number().min(-180, "Longitude inválida.").max(180, "Longitude inválida."),
  accuracy: z.number().nonnegative("Precisão inválida.").nullish(),
  altitude: z.number().nullish(),
  heading: z.number().min(0, "Direção inválida.").max(360, "Direção inválida.").nullish(),
  speed: z.number().nonnegative("Velocidade inválida.").nullish(),
  capturedAt: z.iso.datetime({ offset: true, message: "Data de captura inválida." }),
});

export type LiveLocationUpdateInput = z.infer<typeof liveLocationUpdateSchema>;
export type AlertLocationInput = z.infer<typeof alertLocationInputSchema>;
export type CreateAlertInput = z.infer<typeof createAlertSchema>;
export type ListAlertsQuery = z.infer<typeof listAlertsQuerySchema>;
