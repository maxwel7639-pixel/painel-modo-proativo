ALTER TABLE opportunities ADD COLUMN verdict text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN check_label text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN check_url text;
