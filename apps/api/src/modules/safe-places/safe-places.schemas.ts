import { z } from "zod";

/**
 * Validação de Locais Seguros (ADR 0017).
 *
 * - Nome: espaços aparados e colapsados, 1..60 caracteres.
 * - Latitude −90..90, longitude −180..180 (números finitos).
 * - Raio inteiro de 50 a 1000 m.
 * - Objetos `strict`: campo desconhecido (ex.: `userId`, `id`) → 400. Nenhum
 *   campo de propriedade/identidade é aceito do cliente (mass assignment).
 */
export const SAFE_PLACE_NAME_MAX_LENGTH = 60;
export const SAFE_PLACE_MIN_RADIUS_METERS = 50;
export const SAFE_PLACE_MAX_RADIUS_METERS = 1000;
export const SAFE_PLACE_DEFAULT_RADIUS_METERS = 150;
export const SAFE_PLACES_PER_USER_LIMIT = 20;

const nameSchema = z
  .string({ message: "Informe um nome para o local." })
  .transform((value) => value.replace(/\s+/g, " ").trim())
  .pipe(
    z
      .string()
      .min(1, "Informe um nome para o local.")
      .max(SAFE_PLACE_NAME_MAX_LENGTH, "Nome muito longo (máximo de 60 caracteres)."),
  );

const latitudeSchema = z
  .number({ message: "Latitude inválida." })
  .finite("Latitude inválida.")
  .min(-90, "Latitude inválida.")
  .max(90, "Latitude inválida.");

const longitudeSchema = z
  .number({ message: "Longitude inválida." })
  .finite("Longitude inválida.")
  .min(-180, "Longitude inválida.")
  .max(180, "Longitude inválida.");

const radiusSchema = z
  .number({ message: "Raio inválido." })
  .int("O raio precisa ser um número inteiro de metros.")
  .min(SAFE_PLACE_MIN_RADIUS_METERS, "O raio mínimo é de 50 m.")
  .max(SAFE_PLACE_MAX_RADIUS_METERS, "O raio máximo é de 1000 m.");

export const createSafePlaceSchema = z
  .object({
    name: nameSchema,
    latitude: latitudeSchema,
    longitude: longitudeSchema,
    radiusMeters: radiusSchema,
  })
  .strict();

export const updateSafePlaceSchema = z
  .object({
    name: nameSchema.optional(),
    latitude: latitudeSchema.optional(),
    longitude: longitudeSchema.optional(),
    radiusMeters: radiusSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (Object.values(value).every((field) => field === undefined)) {
      ctx.addIssue({ code: "custom", path: [], message: "Nada para atualizar." });
    }
    // Posição é um par: mover só a latitude criaria um ponto que ninguém escolheu.
    if ((value.latitude === undefined) !== (value.longitude === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["latitude"],
        message: "Informe latitude e longitude juntas.",
      });
    }
  });

export type CreateSafePlaceInput = z.infer<typeof createSafePlaceSchema>;
export type UpdateSafePlaceInput = z.infer<typeof updateSafePlaceSchema>;
