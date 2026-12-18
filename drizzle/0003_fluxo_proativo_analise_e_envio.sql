ALTER TABLE opportunities ADD COLUMN analysis_status text NOT NULL DEFAULT 'nao_pedida';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN proposal_text text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN send_status text NOT NULL DEFAULT 'nao_agendado';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN scheduled_for text;
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN workflow_note text NOT NULL DEFAULT '';
