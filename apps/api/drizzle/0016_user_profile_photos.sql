CREATE TABLE "user_profile_photos" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"content" "bytea" NOT NULL,
	"media_type" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"byte_size" integer NOT NULL,
	"version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_profile_photos_media_type" CHECK ("user_profile_photos"."media_type" = 'image/jpeg'),
	CONSTRAINT "user_profile_photos_dimensions" CHECK ("user_profile_photos"."width" between 1 and 1024 and "user_profile_photos"."height" between 1 and 1024),
	CONSTRAINT "user_profile_photos_byte_size" CHECK ("user_profile_photos"."byte_size" between 1 and 131072 and "user_profile_photos"."byte_size" = octet_length("user_profile_photos"."content")),
	CONSTRAINT "user_profile_photos_version_length" CHECK (char_length("user_profile_photos"."version") between 16 and 64)
);
--> statement-breakpoint
ALTER TABLE "user_profile_photos" ADD CONSTRAINT "user_profile_photos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;