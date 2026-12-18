ALTER TABLE opportunities ADD COLUMN nota_motivo text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN rascunho text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN rascunho_em text;
--> statement-breakpoint
UPDATE opportunities
SET rascunho = proposal_text
WHERE rascunho = ''
  AND proposal_text <> '';
