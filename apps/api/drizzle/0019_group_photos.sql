CREATE TABLE "trusted_group_photos" (
	"group_id" uuid PRIMARY KEY NOT NULL,
	"content" "bytea" NOT NULL,
	"media_type" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"byte_size" integer NOT NULL,
	"version" text NOT NULL,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trusted_group_photos_media_type" CHECK ("trusted_group_photos"."media_type" = 'image/jpeg'),
	CONSTRAINT "trusted_group_photos_dimensions" CHECK ("trusted_group_photos"."width" between 1 and 1024 and "trusted_group_photos"."height" between 1 and 1024),
	CONSTRAINT "trusted_group_photos_byte_size" CHECK ("trusted_group_photos"."byte_size" between 1 and 131072 and "trusted_group_photos"."byte_size" = octet_length("trusted_group_photos"."content")),
	CONSTRAINT "trusted_group_photos_version_length" CHECK (char_length("trusted_group_photos"."version") between 16 and 64)
);
--> statement-breakpoint
ALTER TABLE "trusted_group_photos" ADD CONSTRAINT "trusted_group_photos_group_id_trusted_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."trusted_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trusted_group_photos" ADD CONSTRAINT "trusted_group_photos_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;