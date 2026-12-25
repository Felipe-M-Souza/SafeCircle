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
-- ADR 0021 — backfill: todo trajeto existente (em andamento ou finalizado)
-- passa a ser compartilhado com o grupo em que foi criado. Nenhuma linha de
-- safe_journeys é alterada ou removida; reexecutar não duplica (PK).
INSERT INTO "safe_journey_groups" ("journey_id", "group_id", "created_at")
SELECT "id", "group_id", "created_at" FROM "safe_journeys"
ON CONFLICT ("journey_id", "group_id") DO NOTHING;--> statement-breakpoint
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
