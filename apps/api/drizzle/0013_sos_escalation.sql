CREATE TYPE "public"."alert_escalation_step_status" AS ENUM('PENDING', 'REQUESTED', 'STOPPED_ACKNOWLEDGED', 'STOPPED_CLOSED', 'STOPPED_NO_RECIPIENTS', 'STOPPED_DISABLED', 'SUPERSEDED');--> statement-breakpoint
CREATE TABLE "alert_escalation_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_id" uuid NOT NULL,
	"step" integer NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" "alert_escalation_step_status" DEFAULT 'PENDING' NOT NULL,
	"processed_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"discarded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_escalation_steps_step_range" CHECK ("alert_escalation_steps"."step" between 1 and 3)
);
--> statement-breakpoint
ALTER TABLE "alert_acknowledgements" ADD COLUMN "confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "alert_escalation_steps" ADD CONSTRAINT "alert_escalation_steps_alert_id_emergency_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."emergency_alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alert_escalation_steps_alert_step_unique" ON "alert_escalation_steps" USING btree ("alert_id","step");--> statement-breakpoint
CREATE INDEX "alert_escalation_steps_pending_due_idx" ON "alert_escalation_steps" USING btree ("due_at") WHERE "alert_escalation_steps"."status" = 'PENDING';