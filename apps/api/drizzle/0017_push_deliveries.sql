CREATE TYPE "public"."push_delivery_status" AS ENUM('ACCEPTED', 'PROVIDER_ACCEPTED', 'FAILED', 'UNKNOWN');--> statement-breakpoint
CREATE TABLE "push_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outbox_event_id" uuid NOT NULL,
	"push_device_id" uuid NOT NULL,
	"token_fingerprint" text NOT NULL,
	"message_type" text NOT NULL,
	"ticket_id" text,
	"status" "push_delivery_status" DEFAULT 'ACCEPTED' NOT NULL,
	"error_code" text,
	"receipt_attempts" integer DEFAULT 0 NOT NULL,
	"next_check_at" timestamp with time zone,
	"accepted_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_push_device_id_push_devices_id_fk" FOREIGN KEY ("push_device_id") REFERENCES "public"."push_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "push_deliveries_event_token_unique" ON "push_deliveries" USING btree ("outbox_event_id","token_fingerprint");--> statement-breakpoint
CREATE INDEX "push_deliveries_push_device_id_idx" ON "push_deliveries" USING btree ("push_device_id");--> statement-breakpoint
CREATE INDEX "push_deliveries_next_check_at_idx" ON "push_deliveries" USING btree ("next_check_at");--> statement-breakpoint
CREATE INDEX "push_deliveries_accepted_at_idx" ON "push_deliveries" USING btree ("accepted_at");