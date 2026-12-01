CREATE TABLE "loss_review_cases" (
	"job_uuid" uuid PRIMARY KEY NOT NULL,
	"job_number" text NOT NULL,
	"baseline_legacy" jsonb NOT NULL,
	"baseline_snapshot_id" uuid NOT NULL,
	"latest_snapshot_id" uuid NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "loss_review_cases_job_number_unique" UNIQUE("job_number")
);
--> statement-breakpoint
CREATE TABLE "loss_review_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"job_uuid" uuid NOT NULL,
	"revision" integer NOT NULL,
	"action" text NOT NULL,
	"values" jsonb NOT NULL,
	"evidence_ids" jsonb NOT NULL,
	"explanation" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"reviewer_name" text NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	CONSTRAINT "loss_review_decisions_request_id_unique" UNIQUE("request_id")
);
--> statement-breakpoint
CREATE TABLE "loss_review_observations" (
	"snapshot_id" uuid NOT NULL,
	"job_uuid" uuid NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "loss_review_observations_snapshot_id_job_uuid_pk" PRIMARY KEY("snapshot_id","job_uuid")
);
--> statement-breakpoint
CREATE TABLE "loss_review_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"import_hash" text NOT NULL,
	"source_hash" text NOT NULL,
	"mapping_hash" text NOT NULL,
	"raw_packet_text" text NOT NULL,
	"raw_mapping_text" text NOT NULL,
	"source_as_of" text NOT NULL,
	"generated_at" text,
	"source_reference" text NOT NULL,
	"coverage" text NOT NULL,
	"imported_by" uuid NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loss_review_snapshots_import_hash_unique" UNIQUE("import_hash")
);
--> statement-breakpoint
ALTER TABLE "loss_review_cases" ADD CONSTRAINT "loss_review_cases_baseline_snapshot_id_loss_review_snapshots_id_fk" FOREIGN KEY ("baseline_snapshot_id") REFERENCES "public"."loss_review_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_review_cases" ADD CONSTRAINT "loss_review_cases_latest_snapshot_id_loss_review_snapshots_id_fk" FOREIGN KEY ("latest_snapshot_id") REFERENCES "public"."loss_review_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_review_decisions" ADD CONSTRAINT "loss_review_decisions_job_uuid_loss_review_cases_job_uuid_fk" FOREIGN KEY ("job_uuid") REFERENCES "public"."loss_review_cases"("job_uuid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_review_decisions" ADD CONSTRAINT "loss_review_decisions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_review_decisions" ADD CONSTRAINT "loss_review_decisions_snapshot_id_loss_review_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."loss_review_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_review_observations" ADD CONSTRAINT "loss_review_observations_snapshot_id_loss_review_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."loss_review_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_review_observations" ADD CONSTRAINT "loss_review_observations_job_uuid_loss_review_cases_job_uuid_fk" FOREIGN KEY ("job_uuid") REFERENCES "public"."loss_review_cases"("job_uuid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_review_snapshots" ADD CONSTRAINT "loss_review_snapshots_imported_by_users_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loss_review_decisions_job_revision_uq" ON "loss_review_decisions" USING btree ("job_uuid","revision");--> statement-breakpoint
CREATE INDEX "loss_review_decisions_job_idx" ON "loss_review_decisions" USING btree ("job_uuid");