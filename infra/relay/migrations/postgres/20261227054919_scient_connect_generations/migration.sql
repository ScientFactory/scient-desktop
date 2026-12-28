CREATE TABLE "scient_connect_identities" (
	"environment_id" varchar(191),
	"environment_public_key" text,
	"committed" bigint DEFAULT 0 NOT NULL,
	"retired" bigint DEFAULT 0 NOT NULL,
	"stopped" bigint DEFAULT 0 NOT NULL,
	"copy" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "scient_connect_identities_pkey" PRIMARY KEY("environment_id","environment_public_key")
);
--> statement-breakpoint
ALTER TABLE "relay_environment_links" ADD COLUMN "connect_generation" bigint;