CREATE TABLE "safe_places" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"radius_meters" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "safe_places_latitude_range" CHECK ("safe_places"."latitude" between -90 and 90),
	CONSTRAINT "safe_places_longitude_range" CHECK ("safe_places"."longitude" between -180 and 180),
	CONSTRAINT "safe_places_radius_range" CHECK ("safe_places"."radius_meters" between 50 and 1000),
	CONSTRAINT "safe_places_name_length" CHECK (char_length("safe_places"."name") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD COLUMN "destination_safe_place_id" uuid;--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD COLUMN "destination_latitude" double precision;--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD COLUMN "destination_longitude" double precision;--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD COLUMN "destination_radius_meters" integer;--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD COLUMN "destination_area_entered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "safe_places" ADD CONSTRAINT "safe_places_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "safe_places_user_id_idx" ON "safe_places" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD CONSTRAINT "safe_journeys_destination_safe_place_id_safe_places_id_fk" FOREIGN KEY ("destination_safe_place_id") REFERENCES "public"."safe_places"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "safe_journeys_destination_safe_place_id_idx" ON "safe_journeys" USING btree ("destination_safe_place_id");--> statement-breakpoint
ALTER TABLE "safe_journeys" ADD CONSTRAINT "safe_journeys_destination_area_complete" CHECK (("safe_journeys"."destination_latitude" is null) = ("safe_journeys"."destination_longitude" is null) and ("safe_journeys"."destination_latitude" is null) = ("safe_journeys"."destination_radius_meters" is null));