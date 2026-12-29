-- Promote the existing unique index without rebuilding it. The check for null job IDs
-- can block claims even after the lock is acquired, so bound the statement too.
SET LOCAL lock_timeout = '3s';--> statement-breakpoint
SET LOCAL statement_timeout = '5s';--> statement-breakpoint
ALTER TABLE "relay_delivery_attempts" DROP CONSTRAINT "relay_delivery_attempts_pkey";--> statement-breakpoint
ALTER TABLE "relay_delivery_attempts" ADD CONSTRAINT "relay_delivery_attempts_pkey" PRIMARY KEY USING INDEX "idx_relay_delivery_attempts_source_job";
