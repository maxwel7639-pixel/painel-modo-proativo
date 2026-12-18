ALTER TABLE opportunities ADD COLUMN analise_bom text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN analise_ruim text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN analise_conclusao text NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE opportunities
SET
  analise_bom = good_points,
  analise_ruim = bad_points,
  analise_conclusao = explanation
WHERE analysis_status = 'pronta'
  AND analise_bom = ''
  AND analise_ruim = ''
  AND analise_conclusao = '';
