CREATE TYPE "public"."alert_notification_status" AS ENUM('PENDING', 'NO_ELIGIBLE_RECIPIENTS', 'FORWARDED', 'FAILED', 'UNCONFIRMED');--> statement-breakpoint
CREATE TABLE "alert_notification_statuses" (
	"alert_id" uuid PRIMARY KEY NOT NULL,
	"status" "alert_notification_status" DEFAULT 'PENDING' NOT NULL,
	"eligible_members" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatch_started_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "alert_notification_statuses" ADD CONSTRAINT "alert_notification_statuses_alert_id_emergency_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."emergency_alerts"("id") ON DELETE cascade ON UPDATE no action;