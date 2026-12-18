ALTER TABLE day_tasks ADD COLUMN check_status TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE day_tasks ADD COLUMN check_note TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE day_tasks ADD COLUMN check_started_at TEXT;
