import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const PLATFORMS = [
  "99Freelas",
  "Workana",
  "LinkedIn",
  "Instagram empresa",
  "Instagram pessoal",
  "WhatsApp",
  "Outro",
] as const;

export const STAGES = [
  "aguardando_decisao",
  "proposta_preparada",
  "proposta_enviada",
  "respondeu",
  "reuniao",
  "fechado",
  "sem_resposta",
  "descartado",
] as const;

export const opportunities = sqliteTable("opportunities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  platform: text("platform", { enum: PLATFORMS }).notNull(),
  stage: text("stage", { enum: STAGES }).notNull(),
  valueMin: integer("value_min"),
  valueMax: integer("value_max"),
  score: integer("score"),
  nextAction: text("next_action").notNull().default(""),
  explanation: text("explanation").notNull().default(""),
  dueDate: text("due_date"),
  sourceUrl: text("source_url"),
  // Fluxo proativo dentro do painel: pedir análise, aprovar e
  // preparar já agenda/envia, sem depender da conversa.
  analysisStatus: text("analysis_status", {
    enum: ["nao_pedida", "analisando", "pronta", "erro"],
  })
    .notNull()
    .default("nao_pedida"),
  proposalText: text("proposal_text").notNull().default(""),
  sendStatus: text("send_status", {
    enum: [
      "nao_agendado",
      "preparando",
      "agendado",
      "enviando",
      "enviado",
      // Legado: envio esperava o Chrome físico. Mantido
      // só pra ler cartão antigo; a fila nova é aguardando_nuvem.
      "aguardando_chrome",
      "aguardando_nuvem",
      "erro",
    ],
  })
    .notNull()
    .default("nao_agendado"),
  scheduledFor: text("scheduled_for"),
  // Fila de envio na nuvem (nada pode
  // depender de outra máquina). send_attempts conta as
  // tentativas automáticas; next_retry_at (ISO) é quando a próxima
  // tentativa sai sozinha, com espera crescente entre elas.
  sendAttempts: integer("send_attempts").notNull().default(0),
  nextRetryAt: text("next_retry_at"),
  workflowNote: text("workflow_note").notNull().default(""),
  // Análise em linguagem simples: o cartão abre com o
  // veredito em palavras do dia a dia, sem jargão. Quando falta conferir
  // alguma coisa, check_label diz exatamente o que olhar e check_url é a
  // rota direta (link do projeto/e-mail), nunca um "confira isso" solto.
  verdict: text("verdict", {
    enum: ["", "propor", "conferir_antes", "nao_propor"],
  })
    .notNull()
    .default(""),
  // Por que sim e por que não (depois do
  // cartão do home office 3D): o veredito sozinho não explicava. Cada
  // lado guarda um motivo por linha, em palavras simples, e o cartão
  // mostra os dois: "O que está a favor" e "O que está contra". Lado
  // sem nada de verdade guarda a frase "Nada a favor/contra que eu
  // tenha visto."; nunca motivo inventado pra preencher.
  goodPoints: text("good_points").notNull().default(""),
  badPoints: text("bad_points").notNull().default(""),
  // Contrato do painel (README do repo modo-proativo): a análise mora em analise.bom, analise.ruim e
  // analise.conclusao. As 6 análises gravadas só como goodPoints,
  // badPoints e explanation apareciam incompletas porque o painel lê
  // só esses nomes. Estas colunas guardam o contrato; os campos
  // antigos continuam preenchidos como espelho, sem apagar nada.
  analiseBom: text("analise_bom").notNull().default(""),
  analiseRuim: text("analise_ruim").notNull().default(""),
  analiseConclusao: text("analise_conclusao").notNull().default(""),
  checkLabel: text("check_label").notNull().default(""),
  checkUrl: text("check_url"),
  // Lista única: toda oportunidade nova entra com nota
  // (score) e o motivo dela; todas as aguardando_decisao ficam numa
  // lista só, qualquer nota, com a nota ao lado do cartão e filtro de
  // etapa no topo. Sem separar lista do dia de fora da lista.
  notaMotivo: text("nota_motivo").notNull().default(""),
  // Contrato do rascunho (README do modo-proativo): rascunho é o texto
  // da proposta já escrito no cartão e rascunho_em é quando ele foi
  // gravado (ISO). Gravar rascunho não é enviar: não muda etapa, não
  // aprova e não agenda envio. proposal_text antigo conta como
  // rascunho e é mantido como espelho do mesmo texto.
  rascunho: text("rascunho").notNull().default(""),
  rascunhoEm: text("rascunho_em"),
  // Conferência pedida no painel: quando o dono clica em
  // "Confere pra mim"/"Analisar pra mim", o cartão fica em destaque na
  // lista única até ele decidir, mesmo se a nota voltar abaixo de 7.
  // ISO de quando pediu; limpa ao
  // aprovar, descartar ou tirar do destaque.
  conferenciaPedidaEm: text("conferencia_pedida_em"),
  // Liberação real do envio: dia e hora em que a plataforma
  // deixa enviar (fim da exclusividade/cota), conferido na plataforma e
  // gravado no cartão como "AAAA-MM-DDTHH:MM" no fuso do painel. Null =
  // ainda não conferido ou já liberado; nunca é horário inventado
  // (o padrão antigo "amanhã às 09:00" não era liberação nenhuma).
  liberacaoEm: text("liberacao_em"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const activityLogs = sqliteTable("activity_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  platform: text("platform", { enum: PLATFORMS }).notNull(),
  prospected: integer("prospected").notNull().default(0),
  proposalsSent: integer("proposals_sent").notNull().default(0),
  responses: integer("responses").notNull().default(0),
  notes: text("notes").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Preferências do painel (ex.: tema claro/cinza). Guardadas no servidor,
// não só no aparelho: a escolha sobrevive a recarregar, trocar de aparelho
// e republicar o painel. Antes o tema vivia só no localStorage e voltava
// para claro sozinho quando essa memória sumia.
export const preferences = sqliteTable("preferences", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const dayTasks = sqliteTable("day_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  date: text("date").notNull(),
  platform: text("platform").notNull().default(""),
  done: integer("done", { mode: "boolean" }).notNull().default(false),
  // Tarefa atrasada confere sozinha: vencida e pendente, o
  // painel manda o agente conferir sem o dono pedir. "conferindo" =
  // conferência rodando; "precisa_decisao" = conferida e só falta ele
  // decidir (check_note diz a decisão); "erro" = não deu pra conferir,
  // tenta de novo sozinho depois. Nunca fica só "atrasada" esperando.
  checkStatus: text("check_status", {
    enum: ["", "conferindo", "precisa_decisao", "erro"],
  })
    .notNull()
    .default(""),
  checkNote: text("check_note").notNull().default(""),
  checkStartedAt: text("check_started_at"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
