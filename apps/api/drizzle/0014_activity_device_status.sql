CREATE TYPE "public"."device_charging_state" AS ENUM('CHARGING', 'FULL', 'NOT_CHARGING', 'UNKNOWN');--> statement-breakpoint
CREATE TYPE "public"."device_status_share_status" AS ENUM('ACTIVE', 'STOPPED');--> statement-breakpoint
CREATE TYPE "public"."device_status_stop_reason" AS ENUM('STOPPED_BY_USER', 'ACTIVITY_ENDED', 'REPLACED', 'SIGNED_OUT', 'ACCESS_LOST', 'DISABLED');--> statement-breakpoint
CREATE TABLE "activity_device_status" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_id" uuid,
	"journey_id" uuid,
	"user_id" uuid NOT NULL,
	"source_session_id" uuid,
	"status" "device_status_share_status" DEFAULT 'ACTIVE' NOT NULL,
	"stop_reason" "device_status_stop_reason",
	"battery_level" integer,
	"charging_state" "device_charging_state",
	"last_sequence" integer DEFAULT 0 NOT NULL,
	"sample_captured_at" timestamp with time zone,
	"last_received_at" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_device_status_one_activity" CHECK (num_nonnulls("activity_device_status"."alert_id", "activity_device_status"."journey_id") = 1),
	CONSTRAINT "activity_device_status_battery_range" CHECK ("activity_device_status"."battery_level" is null or "activity_device_status"."battery_level" between 0 and 100),
	CONSTRAINT "activity_device_status_sequence_positive" CHECK ("activity_device_status"."last_sequence" >= 0)
);
--> statement-breakpoint
ALTER TABLE "activity_device_status" ADD CONSTRAINT "activity_device_status_alert_id_emergency_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."emergency_alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_device_status" ADD CONSTRAINT "activity_device_status_journey_id_safe_journeys_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."safe_journeys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_device_status" ADD CONSTRAINT "activity_device_status_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_device_status" ADD CONSTRAINT "activity_device_status_source_session_id_auth_sessions_id_fk" FOREIGN KEY ("source_session_id") REFERENCES "public"."auth_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_device_status_active_alert_unique" ON "activity_device_status" USING btree ("alert_id") WHERE "activity_device_status"."status" = 'ACTIVE' and "activity_device_status"."alert_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_device_status_active_journey_unique" ON "activity_device_status" USING btree ("journey_id") WHERE "activity_device_status"."status" = 'ACTIVE' and "activity_device_status"."journey_id" is not null;--> statement-breakpoint
CREATE INDEX "activity_device_status_alert_id_idx" ON "activity_device_status" USING btree ("alert_id");--> statement-breakpoint
CREATE INDEX "activity_device_status_journey_id_idx" ON "activity_device_status" USING btree ("journey_id");--> statement-breakpoint
CREATE INDEX "activity_device_status_user_id_idx" ON "activity_device_status" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "activity_device_status_source_session_idx" ON "activity_device_status" USING btree ("source_session_id");--> statement-breakpoint
CREATE INDEX "activity_device_status_active_received_idx" ON "activity_device_status" USING btree ("last_received_at") WHERE "activity_device_status"."status" = 'ACTIVE';