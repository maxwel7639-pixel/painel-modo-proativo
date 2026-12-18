ALTER TABLE opportunities ADD COLUMN send_attempts integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE opportunities ADD COLUMN next_retry_at text;
--> statement-breakpoint
UPDATE opportunities SET workflow_note = replace(replace(replace(replace(workflow_note, 'sem depender do teu Chrome nem do notebook', 'sem depender de Chrome nem de notebook'), 'pelo teu Chrome', 'pela nuvem'), 'esperando teu Chrome', 'na fila da nuvem'), 'teu Chrome', 'a nuvem') WHERE workflow_note LIKE '%Chrome%' AND send_status <> 'aguardando_chrome';
--> statement-breakpoint
UPDATE opportunities SET send_status = 'aguardando_nuvem', next_retry_at = NULL, workflow_note = 'Ainda não foi enviada: está na fila da nuvem e tento de novo sozinho em poucos minutos, sem depender de Chrome nem de notebook.' WHERE send_status = 'aguardando_chrome';
--> statement-breakpoint
UPDATE opportunities SET send_status = 'aguardando_nuvem', next_retry_at = NULL, workflow_note = 'Ainda não foi enviada: está na fila da nuvem e tento de novo sozinho em poucos minutos, sem depender de Chrome nem de notebook.' WHERE stage = 'proposta_preparada' AND send_status = 'erro' AND (workflow_note LIKE '%Abre o Chrome%' OR workflow_note LIKE '%aguardando o Chrome%' OR workflow_note LIKE '%numa das máquinas%');
--> statement-breakpoint
UPDATE opportunities SET workflow_note = 'Ainda não foi enviada: o cartão foi descartado e não está na fila. Envio novo é pela nuvem, sem depender de Chrome nem de notebook.' WHERE stage = 'descartado' AND workflow_note LIKE '%Abre o Chrome%';
--> statement-breakpoint
UPDATE opportunities SET workflow_note = replace(workflow_note, 'sem depender do a nuvem nem do notebook', 'sem depender de Chrome nem de notebook') WHERE workflow_note LIKE '%do a nuvem%';
