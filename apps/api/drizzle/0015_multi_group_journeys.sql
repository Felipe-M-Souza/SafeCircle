CREATE TABLE "safe_journey_groups" (
	"journey_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "safe_journey_groups_pk" PRIMARY KEY("journey_id","group_id")
);
--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "safe_journey_groups" ADD CONSTRAINT "safe_journey_groups_journey_id_safe_journeys_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."safe_journeys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safe_journey_groups" ADD CONSTRAINT "safe_journey_groups_group_id_trusted_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."trusted_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "safe_journey_groups_group_id_idx" ON "safe_journey_groups" USING btree ("group_id");--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD CONSTRAINT "safe_journeys_cancel_reason_valid" CHECK ("safe_journeys"."cancel_reason" is null or ("safe_journeys"."status" = 'CANCELLED' and "safe_journeys"."cancel_reason" in ('OWNER', 'NO_GROUPS')));--> statement-breakpoint
-- ADR 0021 — backfill: o trajeto passa a ser compartilhado com o grupo em
-- que foi criado SÓ se a participação do dono nesse grupo ainda existe. A API
-- anterior apagava a participação ao sair ou remover, sem mexer no trajeto em
-- andamento: copiar `group_id` às cegas devolveria a quem não é mais do grupo
-- o acesso à localização. Finalizados mantêm a associação de criação (dado
-- histórico; a API só a usa enquanto o dono for membro). Nunca outro grupo.
-- Reexecutar não duplica (PK) nem reassocia um cancelado por NO_GROUPS.
INSERT INTO "safe_journey_groups" ("journey_id", "group_id", "created_at")
SELECT sj."id", sj."group_id", sj."created_at" FROM "safe_journeys" AS sj
 WHERE sj."cancel_reason" IS DISTINCT FROM 'NO_GROUPS'
   AND (sj."status" IN ('ARRIVED', 'CANCELLED')
        OR EXISTS (
          SELECT 1 FROM "group_memberships" AS gm
           WHERE gm."group_id" = sj."group_id" AND gm."user_id" = sj."user_id"
        ))
ON CONFLICT ("journey_id", "group_id") DO NOTHING;--> statement-breakpoint
-- ADR 0021 — trajeto EM ANDAMENTO sem nenhum grupo autorizado (o dono saiu ou
-- foi removido do grupo antes desta migration): cancelado com NO_GROUPS, com a
-- sessão de localização e o status do aparelho encerrados (amostra apagada),
-- na mesma transação da migration. Linhas e pontos de localização ficam (a
-- retenção de sempre os apaga). Auditoria sem ator, só IDs e motivo.
WITH "cancelled" AS (
  UPDATE "safe_journeys" AS sj
     SET "status" = 'CANCELLED', "cancelled_at" = now(), "cancel_reason" = 'NO_GROUPS',
         "updated_at" = now()
   WHERE sj."status" IN ('ACTIVE', 'OVERDUE')
     AND NOT EXISTS (SELECT 1 FROM "safe_journey_groups" AS g WHERE g."journey_id" = sj."id")
  RETURNING sj."id", sj."group_id"
), "stopped_sessions" AS (
  UPDATE "journey_location_sessions" AS s
     SET "status" = 'STOPPED', "stopped_at" = now(), "updated_at" = now()
    FROM "cancelled" AS c
   WHERE s."journey_id" = c."id" AND s."status" = 'ACTIVE'
  RETURNING s."id"
), "stopped_device_status" AS (
  UPDATE "activity_device_status" AS d
     SET "status" = 'STOPPED', "stop_reason" = 'ACCESS_LOST', "stopped_at" = now(),
         "updated_at" = now(), "battery_level" = NULL, "charging_state" = NULL,
         "sample_captured_at" = NULL, "last_received_at" = NULL
    FROM "cancelled" AS c
   WHERE d."journey_id" = c."id" AND d."status" = 'ACTIVE'
  RETURNING d."journey_id", c."group_id"
), "audit_cancelled" AS (
  INSERT INTO "audit_events" ("event_type", "target_type", "target_id", "group_id", "outcome", "metadata")
  SELECT 'JOURNEY_CANCELLED', 'JOURNEY', c."id", c."group_id", 'SUCCEEDED',
         '{"reason":"no_groups","source":"migration"}'::jsonb
    FROM "cancelled" AS c
)
INSERT INTO "audit_events" ("event_type", "target_type", "target_id", "group_id", "outcome", "metadata")
SELECT 'DEVICE_STATUS_SHARING_STOPPED', 'JOURNEY', d."journey_id", d."group_id", 'SUCCEEDED',
       '{"resource":"journey","reason":"access_lost"}'::jsonb
  FROM "stopped_device_status" AS d;--> statement-breakpoint
-- ADR 0021 — apagar um grupo não pode destruir um trajeto ainda compartilhado
-- com outros grupos. `safe_journeys.group_id` (grupo principal) tem FK com
-- cascade; antes de o grupo sumir, os trajetos que apontam para ele e ainda têm
-- outro grupo são reapontados para esse outro (o mais antigo). Só cai, como
-- antes, o trajeto cujo ÚNICO grupo era o apagado.
CREATE FUNCTION "safe_journeys_repoint_primary_group"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "safe_journeys" AS sj
     SET "group_id" = (
       SELECT other."group_id" FROM "safe_journey_groups" AS other
        WHERE other."journey_id" = sj."id" AND other."group_id" <> OLD."id"
        ORDER BY other."created_at", other."group_id"
        LIMIT 1
     )
   WHERE sj."group_id" = OLD."id"
     AND EXISTS (
       SELECT 1 FROM "safe_journey_groups" AS other
        WHERE other."journey_id" = sj."id" AND other."group_id" <> OLD."id"
     );
  RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "trusted_groups_repoint_journeys_before_delete"
BEFORE DELETE ON "trusted_groups"
FOR EACH ROW EXECUTE FUNCTION "safe_journeys_repoint_primary_group"();
