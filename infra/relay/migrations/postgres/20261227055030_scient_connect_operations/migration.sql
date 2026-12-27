CREATE TABLE "scient_connect_operations" (
	"environment_id" varchar(191),
	"user_id" varchar(191),
	"owner" text NOT NULL,
	"expires_at" bigint NOT NULL,
	CONSTRAINT "scient_connect_operations_pkey" PRIMARY KEY("user_id","environment_id")
);
