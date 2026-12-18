ALTER TABLE opportunities ADD COLUMN conferencia_pedida_em text;
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN liberacao_em text;
--> statement-breakpoint
UPDATE opportunities
SET conferencia_pedida_em = strftime('%Y-%m-%dT%H:%M:%fZ', updated_at / 1000, 'unixepoch')
WHERE stage = 'aguardando_decisao' AND analysis_status = 'analisando';
