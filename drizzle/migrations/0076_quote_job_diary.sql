CREATE TABLE "quote_diary_revisions" (
	"quote_id" uuid NOT NULL,
	"revision_at" timestamp with time zone NOT NULL,
	"pdf_fingerprint" text NOT NULL,
	"ended_at" timestamp with time zone,
	"scanned_until" timestamp with time zone,
	CONSTRAINT "quote_diary_revisions_quote_id_revision_at_pk" PRIMARY KEY("quote_id","revision_at")
);

--> statement-breakpoint
CREATE TABLE "quote_diary_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"job_uuid" uuid NOT NULL,
	"note" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"delivered_at" timestamp with time zone,
	"retry_after" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
ALTER TABLE "quote_diary_revisions" ADD CONSTRAINT "quote_diary_revisions_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "quote_diary_notes" ADD CONSTRAINT "quote_diary_notes_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "quote_diary_notes_event_idx" ON "quote_diary_notes" USING btree ("quote_id","event_key");
--> statement-breakpoint
CREATE INDEX "quote_diary_notes_pending_idx" ON "quote_diary_notes" USING btree ("quote_id","occurred_at","event_key") WHERE "quote_diary_notes"."delivered_at" is null;
--> statement-breakpoint
CREATE INDEX "quote_events_diary_scan_idx" ON "quote_events" USING btree ("quote_id","created_at","id");
--> statement-breakpoint
ALTER TABLE public.quote_events ADD COLUMN pdf_revision_fingerprint text;
--> statement-breakpoint
LOCK TABLE public.quotes IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
INSERT INTO public.quote_diary_revisions (quote_id, revision_at, pdf_fingerprint)
SELECT q.id, date_trunc('milliseconds', greatest(q.created_at, tracked.last_revision_at)),
  encode(sha256(convert_to(q.pdf_storage_key, 'UTF8')), 'hex')
FROM public.quotes AS q
LEFT JOIN (
  SELECT target_id, max(created_at) AS last_revision_at
  FROM public.audit_log
  WHERE action = 'quote.tracked_created' AND entity_type = 'quote'
  GROUP BY target_id
) AS tracked ON tracked.target_id = q.id
WHERE q.pdf_storage_key IS NOT NULL AND q.archived_at IS NULL;
--> statement-breakpoint
CREATE FUNCTION public.record_quote_diary_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  boundary timestamptz := date_trunc('milliseconds', clock_timestamp());
  active_revision timestamptz;
  available boolean := NEW.pdf_storage_key IS NOT NULL AND NEW.archived_at IS NULL;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.pdf_storage_key IS NOT DISTINCT FROM OLD.pdf_storage_key
      AND (NEW.archived_at IS NULL) = (OLD.archived_at IS NULL) THEN
      RETURN NEW;
    END IF;

    SELECT max(revision_at) INTO active_revision
    FROM public.quote_diary_revisions WHERE quote_id = NEW.id;
    boundary := greatest(boundary, active_revision + interval '1 millisecond');

    UPDATE public.quote_diary_revisions SET ended_at = boundary
    WHERE quote_id = NEW.id AND ended_at IS NULL;
  END IF;

  IF available THEN
    INSERT INTO public.quote_diary_revisions (quote_id, revision_at, pdf_fingerprint)
    VALUES (NEW.id, boundary, encode(sha256(convert_to(NEW.pdf_storage_key, 'UTF8')), 'hex'));
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER quote_diary_revision_changed
AFTER INSERT OR UPDATE OF pdf_storage_key, archived_at ON public.quotes
FOR EACH ROW EXECUTE FUNCTION public.record_quote_diary_revision();
