ALTER TABLE "loss_review_snapshots" ALTER COLUMN "imported_by" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "loss_review_snapshots" ADD COLUMN "source_kind" text DEFAULT 'manual-import' NOT NULL;
--> statement-breakpoint
ALTER TABLE "loss_review_snapshots" ADD CONSTRAINT "loss_review_snapshots_source_actor_check" CHECK (("loss_review_snapshots"."source_kind" = 'manual-import' AND "loss_review_snapshots"."imported_by" IS NOT NULL) OR ("loss_review_snapshots"."source_kind" = 'kanban-bot' AND "loss_review_snapshots"."imported_by" IS NULL));
