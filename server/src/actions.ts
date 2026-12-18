import {
defineAction,
finishBackgroundRefresh,
refreshStatus,
refreshStatusSchema,
startBackgroundRefresh,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { and, asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import { PLATFORMS, STAGES } from "./schema";

const REFRESH_KEY = "modo-proativo";

/**
 * Configuração de quem usa o painel (nome,
 * @ do Instagram e fuso estavam fixos
 * numa pessoa só).
 * Guardada em preferences; sem configuração, vale o padrão atual.
 */
export interface PanelConfig {
  nome: string;
  instagramEmpresa: string;
  instagramPessoal: string;
  fuso: string;
}
/** Fuso usado quando o fuso gravado não é válido. */
const FUSO_PADRAO = "America/Sao_Paulo";
/** Painel novo sem configuração nasce genérico, sem identidade de outra empresa. */
const CONFIG_NOVO: PanelConfig = {
  nome: "Meu painel",
  instagramEmpresa: "",
  instagramPessoal: "",
  fuso: "America/Sao_Paulo",
};
const configSchema = z.object({
  nome: z.string().trim().min(1, "Escreve o nome que aparece no painel.").max(60),
  instagramEmpresa: z.string().trim().max(40),
  instagramPessoal: z.string().trim().max(40),
  fuso: z.string().trim().min(1).max(60),
});
/**
 * Nome da plataforma como o agente deve ler: as vagas fixas de Instagram
 * viram o @ da Configuração, pra o agente nunca ir conferir a conta errada.
 */
function rotuloDaPlataforma(platform: string, config: PanelConfig): string {
  if (!INSTAGRAM_PLATFORMS.includes(platform)) return platform;
  const empresa = platform === INSTAGRAM_PLATFORMS[0];
  const arroba = (empresa ? config.instagramEmpresa : config.instagramPessoal).trim();
  return arroba
    ? `Instagram ${arroba} (conta ${empresa ? "da empresa" : "pessoal"})`
    : `Instagram, conta ${empresa ? "da empresa" : "pessoal"} sem @ configurado`;
}
/** Os @ do Instagram do painel como o agente lê, já sem @ vazio. */
function instagramDoPainel(config: PanelConfig): string {
  const contas = [
    config.instagramEmpresa.trim() && `conta da empresa ${config.instagramEmpresa.trim()}`,
    config.instagramPessoal.trim() && `conta pessoal ${config.instagramPessoal.trim()}`,
  ].filter(Boolean);
  return contas.length
    ? `${contas.join(" e ")}, 10 pessoas novas/dia/conta, aquecimento espontâneo sem padrão robotizado`
    : "nenhum @ configurado no painel: não registra nada de Instagram";
}
/**
 * O serviço do dono do painel no modelo de resposta ao cliente:
 * serviço, o que entrega, forma de pagamento e próximo passo. Guardado à parte da configuração, na chave
 * "modelo_resposta" de preferences; sem nada guardado, o modelo mostra os campos entre colchetes.
 */
const modeloRespostaSchema = z.object({
  servico: z.string().trim().max(200),
  entrega: z.string().trim().max(400),
  pagamento: z.string().trim().max(200),
  proximoPasso: z.string().trim().max(300),
});
export type ModeloResposta = z.infer<typeof modeloRespostaSchema>;
const MODELO_RESPOSTA_VAZIO: ModeloResposta = { servico: "", entrega: "", pagamento: "", proximoPasso: "" };
async function readModeloResposta(ctx: Ctx): Promise<ModeloResposta> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.preferences)
    .where(eq(schema.preferences.key, "modelo_resposta"))
    .limit(1);
  if (!rows[0]) return MODELO_RESPOSTA_VAZIO;
  try {
    const parsed = modeloRespostaSchema.safeParse(JSON.parse(rows[0].value));
    return parsed.success ? parsed.data : MODELO_RESPOSTA_VAZIO;
  } catch {
    return MODELO_RESPOSTA_VAZIO;
  }
}
async function readConfig(ctx: Ctx): Promise<PanelConfig> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.preferences)
    .where(eq(schema.preferences.key, "config"))
    .limit(1);
  if (!rows[0]) {
    // Sem configuração gravada, o painel é sempre genérico, mesmo com
    // cartões: o cliente novo pode ganhar cartões na primeira atualização
    // antes de salvar a Configuração, e não pode herdar o nome de outra empresa.
    return CONFIG_NOVO;
  }
  try {
    const parsed = configSchema.safeParse(JSON.parse(rows[0].value));
    return parsed.success ? parsed.data : CONFIG_NOVO;
  } catch {
    return CONFIG_NOVO;
  }
}
function fusoValido(fuso: string): boolean {
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: fuso });
    return true;
  } catch {
    return false;
  }
}

/** Tema guardado no servidor; null quando a pessoa ainda não escolheu. */
async function readTema(ctx: Ctx): Promise<"claro" | "cinza" | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.preferences)
    .where(eq(schema.preferences.key, "tema"))
    .limit(1);
  const value = rows[0]?.value;
  return value === "claro" || value === "cinza" ? value : null;
}

/**
 * Contrato da análise (README do repo modo-proativo): dentro de
 * `analise`, os campos `bom`, `ruim` e `conclusao`. É só esses nomes
 * que o painel lê; análise gravada só como goodPoints/badPoints/
 * explanation aparecia incompleta. Toda
 * gravação preenche analise.* e mantém os campos antigos como
 * espelho, sem apagar nada.
 */
const analiseSchema = z.object({
  bom: z.string().trim().max(900),
  ruim: z.string().trim().max(900),
  conclusao: z.string().trim().max(1200),
});
type Analise = z.infer<typeof analiseSchema>;

/** Análise de uma linha guardada: contrato primeiro, espelho antigo depois. */
function analiseOf(row: {
  analiseBom: string;
  analiseRuim: string;
  analiseConclusao: string;
  goodPoints: string;
  badPoints: string;
  explanation: string;
}): Analise {
  return {
    bom: row.analiseBom || row.goodPoints,
    ruim: row.analiseRuim || row.badPoints,
    conclusao: row.analiseConclusao || row.explanation,
  };
}

/**
 * Resolve a análise de uma gravação: analise.* manda; campo antigo só
 * entra quando o contrato não veio. Devolve os dois conjuntos prontos
 * pra gravar (contrato + espelho), pra nunca mais nascer análise
 * incompleta no painel.
 */
function resolveAnalise(input: {
  analise?: Partial<Analise> | undefined;
  goodPoints?: string | undefined;
  badPoints?: string | undefined;
  explanation?: string | undefined;
}) {
  const bom = input.analise?.bom || input.goodPoints || "";
  const ruim = input.analise?.ruim || input.badPoints || "";
  const conclusao = input.analise?.conclusao || input.explanation || "";
  return {
    analiseBom: bom,
    analiseRuim: ruim,
    analiseConclusao: conclusao,
    goodPoints: bom,
    badPoints: ruim,
    explanation: conclusao,
  };
}

const platformSchema = z.enum(PLATFORMS);
const stageSchema = z.enum(STAGES);
const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use uma data válida.");
/** Dia e hora "AAAA-MM-DDTHH:MM" no fuso configurado no painel. */
const dateTimeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Use dia e hora válidos.");

const opportunitySchema = z.object({
  id: z.number(),
  title: z.string(),
  platform: platformSchema,
  stage: stageSchema,
  valueMin: z.number().nullable(),
  valueMax: z.number().nullable(),
  score: z.number().nullable(),
  nextAction: z.string(),
  explanation: z.string(),
  dueDate: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  analysisStatus: z.enum(["nao_pedida", "analisando", "pronta", "erro"]),
  proposalText: z.string(),
  sendStatus: z.enum([
    "nao_agendado",
    "preparando",
    "agendado",
    "enviando",
    "enviado",
    "aguardando_chrome",
    "aguardando_nuvem",
    "erro",
  ]),
  scheduledFor: z.string().nullable(),
  send_attempts: z.number(),
  next_retry_at: z.string().nullable(),
  workflowNote: z.string(),
  verdict: z.enum(["", "propor", "conferir_antes", "nao_propor"]),
  goodPoints: z.string(),
  badPoints: z.string(),
  // Contrato que o painel lê: analise.bom, analise.ruim, analise.conclusao.
  analise: analiseSchema,
  checkLabel: z.string(),
  checkUrl: z.string().nullable(),
  // Contrato da lista única: motivo da nota, rascunho (texto ou null),
  // rascunho_em (ISO de quando foi gravado, ou null) e created_at (ISO).
  nota_motivo: z.string(),
  rascunho: z.string().nullable(),
  rascunho_em: z.string().nullable(),
  // Destaque até decidir (conferência pedida) e liberação real do envio.
  conferencia_pedida_em: z.string().nullable(),
  liberacao_em: z.string().nullable(),
  created_at: z.string(),
  updatedAt: z.string(),
  // Cartão de teste: aprovar nele não
  // envia nada nem chama agente; só mostra o que aconteceria.
  teste: z.boolean(),
});

const activitySchema = z.object({
  id: z.number(),
  date: z.string(),
  platform: platformSchema,
  prospected: z.number(),
  proposalsSent: z.number(),
  responses: z.number(),
  notes: z.string(),
});

const taskSchema = z.object({
  id: z.number(),
  title: z.string(),
  date: z.string(),
  platform: z.string(),
  done: z.boolean(),
  // Conferência automática da tarefa atrasada: "" | conferindo |
  // precisa_decisao | erro, com a nota do que foi conferido.
  check_status: z.enum(["", "conferindo", "precisa_decisao", "erro"]),
  check_note: z.string(),
});

const okResponse = z.object({ ok: z.literal(true) });

const opportunityBaseInput = {
  title: z.string().trim().min(1, "Dá um título pra oportunidade.").max(160),
  platform: platformSchema,
  stage: stageSchema,
  valueMin: z.number().int().min(0).max(10000000).nullable(),
  valueMax: z.number().int().min(0).max(10000000).nullable(),
  nextAction: z.string().trim().max(300),
  explanation: z.string().trim().max(600),
  dueDate: dateSchema.nullable(),
  sourceUrl: z.string().trim().max(500).nullable(),
  verdict: z.enum(["", "propor", "conferir_antes", "nao_propor"]).optional(),
  goodPoints: z.string().trim().max(900).optional(),
  badPoints: z.string().trim().max(900).optional(),
  // Contrato da análise: quando vem, manda nos campos antigos (espelho).
  analise: analiseSchema.optional(),
  checkLabel: z.string().trim().max(160).optional(),
  checkUrl: z.string().trim().max(500).nullable().optional(),
  // Rascunho da proposta (contrato): texto já escrito no cartão.
  // Gravar não envia, não aprova e não agenda nada.
  rascunho: z.string().trim().max(6000).optional(),
  // Liberação real conferida na plataforma; null = já liberado/sem trava.
  liberacao_em: dateTimeSchema.nullable().optional(),
};

/** Cartão novo: nota e motivo da nota são obrigatórios. */
const opportunityInput = {
  ...opportunityBaseInput,
  score: z.number().int().min(0, "Dá a nota da oportunidade, de 0 a 10.").max(10),
  nota_motivo: z
    .string()
    .trim()
    .min(1, "Escreve o motivo da nota em palavras simples.")
    .max(600),
};

/** Editar cartão que já existe: nota/motivo podem vir ou ficar os guardados. */
const opportunityUpdateInput = {
  ...opportunityBaseInput,
  score: z.number().int().min(0).max(10).nullable(),
  nota_motivo: z.string().trim().max(600).optional(),
};

function toOpportunity(row: typeof schema.opportunities.$inferSelect) {
  return {
    id: row.id,
    title: row.title,
    platform: row.platform,
    stage: row.stage,
    valueMin: row.valueMin,
    valueMax: row.valueMax,
    score: row.score,
    nextAction: row.nextAction,
    explanation: row.explanation,
    dueDate: row.dueDate,
    sourceUrl: row.sourceUrl,
    analysisStatus: row.analysisStatus,
    proposalText: row.proposalText,
    sendStatus: row.sendStatus,
    scheduledFor: row.scheduledFor,
    send_attempts: row.sendAttempts,
    next_retry_at: row.nextRetryAt,
    workflowNote: row.workflowNote,
    verdict: row.verdict,
    goodPoints: row.goodPoints,
    badPoints: row.badPoints,
    analise: analiseOf(row),
    checkLabel: row.checkLabel,
    checkUrl: row.checkUrl,
    nota_motivo: row.notaMotivo,
    // Texto antigo em proposalText conta como rascunho do cartão.
    rascunho: row.rascunho || row.proposalText || null,
    rascunho_em: row.rascunhoEm,
    conferencia_pedida_em: row.conferenciaPedidaEm,
    liberacao_em: row.liberacaoEm,
    created_at: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    teste: ehCartaoTeste(row),
  };
}

/** Rascunho do cartão: campo do contrato, com proposalText antigo de reserva. */
function rascunhoOf(row: { rascunho: string; proposalText: string }): string {
  return row.rascunho || row.proposalText || "";
}

/**
 * Cartões de teste: o Muse precisa testar
 * o botão Aprovar sem disparar envio de verdade. A marca de teste mora no
 * próprio cartão, no título fixo abaixo, sem coluna nova e sem migration:
 * não há lista separada que possa perder um id e fazer um cartão de teste
 * enviar de verdade. O título de um cartão de teste não pode ser editado,
 * e a atualização automática (saveRefresh) não mexe nele nem cria outro.
 * Criar ou renomear um cartão de verdade com esse título é recusado.
 */
const TITULO_TESTE = "Cartão de teste (nada é enviado)";

function ehCartaoTeste(row: { title: string }): boolean {
  return row.title.trim().toLowerCase() === TITULO_TESTE.toLowerCase();
}

/** Só criarCartaoTeste cria cartão de teste: as outras ações recusam o título. */
function recusarTituloDeTeste(title: string): void {
  if (ehCartaoTeste({ title })) {
    throw new Error(
      `"${TITULO_TESTE}" é o nome reservado do cartão de teste. Usa o botão "Criar cartão de teste" ou outro título.`,
    );
  }
}

const RASCUNHO_TESTE =
  "Oi, aqui é um texto de teste do painel. Este cartão não é de um cliente de verdade e nada dele é enviado.";

/** Cartão de teste que chegou à hora marcada: marca como enviado de mentira. */
function notaTesteEnviado(quando: string): string {
  return `Teste: marcado como enviado em ${quando}. Nada saiu, porque é um cartão de teste.`;
}

const INSTAGRAM_PLATFORMS = ["Instagram empresa", "Instagram pessoal"];

/**
 * Regra de entrada da lista única: cartão novo de freela
 * não entra sem nota nem sem o motivo dela; a nota vai ao lado do
 * cartão, qualquer que seja; nota 7+ aguardando decisão já entra com o
 * rascunho da proposta escrito. Não existe mais separar "lista do dia"
 * de "fora da lista": todas ficam numa lista só, filtrável por etapa.
 * Conversa de Instagram não leva nota e fica fora dessa exigência.
 */
function validarEntradaLista(opp: {
  title: string;
  platform: string;
  stage: string;
  score?: number | null | undefined;
  nota_motivo?: string | undefined;
  rascunho?: string | undefined;
}) {
  if (INSTAGRAM_PLATFORMS.includes(opp.platform)) return;
  if (opp.score === null || opp.score === undefined) {
    throw new Error(
      `Cartão novo não entra sem nota: "${opp.title}" precisa de score de 0 a 10 e nota_motivo antes de entrar no painel.`,
    );
  }
  if (!opp.nota_motivo?.trim()) {
    throw new Error(
      `Cartão novo não entra sem o motivo da nota: escreve nota_motivo de "${opp.title}" em palavras simples.`,
    );
  }
  if (opp.stage === "aguardando_decisao" && opp.score >= 7 && !opp.rascunho?.trim()) {
    throw new Error(
      `Nota ${opp.score}: "${opp.title}" já precisa do rascunho da proposta escrito, citando algo específico do pedido. Gravar o rascunho não envia nada.`,
    );
  }
}

/** Palavras do texto, sem acento nem maiúscula, pra medir semelhança. */
function palavras(texto: string): Set<string> {
  const limpo = texto
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  return new Set(limpo.match(/[a-z0-9]+/g) ?? []);
}

/** Semelhança de vocabulário entre dois rascunhos: 0 a 1 (Jaccard). */
function semelhanca(a: string, b: string): number {
  const pa = palavras(a);
  const pb = palavras(b);
  if (pa.size === 0 || pb.size === 0) return 0;
  let comuns = 0;
  for (const palavra of pa) if (pb.has(palavra)) comuns += 1;
  return comuns / (pa.size + pb.size - comuns);
}

/**
 * Parte 4 da spec: rascunho não repete os outros. Acima de 70% de
 * semelhança com outro rascunho aguardando aprovação, não grava:
 * quem escreveu reescreve citando algo específico deste lead.
 */
function validarRascunhoNaoRepete(
  titulo: string,
  rascunho: string,
  outros: { id: number; title: string; rascunho: string }[],
) {
  for (const outro of outros) {
    if (!outro.rascunho.trim()) continue;
    const pct = semelhanca(rascunho, outro.rascunho);
    if (pct > 0.7) {
      throw new Error(
        `Rascunho de "${titulo}" está ${Math.round(pct * 100)}% parecido com o de "${outro.title}" (limite: 70%). Reescreve citando algo específico deste pedido, sem repetir o texto dos outros. Nada foi gravado nem enviado.`,
      );
    }
  }
}

/** Rascunhos aguardando aprovação, pra comparar com um rascunho novo. */
async function rascunhosDaLista(
  ctx: Ctx,
  excetoId?: number,
): Promise<{ id: number; title: string; rascunho: string }[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.opportunities)
    .where(eq(schema.opportunities.stage, "aguardando_decisao"));
  return rows
    .filter(
      (o) =>
        o.id !== excetoId &&
        !ehCartaoTeste(o) &&
        !INSTAGRAM_PLATFORMS.includes(o.platform) &&
        o.score !== null &&
        o.score >= 7,
    )
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .map((o) => ({ id: o.id, title: o.title, rascunho: rascunhoOf(o) }));
}

/**
 * Linguagem simples da análise (depois de
 * não entender "risco alto de link errado" no cartão da landing de
 * estética): quem lê o painel não é técnico. A análise tem que ser
 * entendida por qualquer pessoa, na primeira leitura, sem perguntar no chat.
 */
const LINGUAGEM_SIMPLES = [
  "Como escrever a análise (obrigatório):",
  "- Fala como gente, em palavras do dia a dia. Nada de jargão: proibido 'risco alto', 'escopo', 'recorrência', 'concorrência', 'orçamento aberto' e afins sem traduzir na mesma frase. Em vez de 'risco alto de link errado', escreve o que aconteceu: 'O link abre outro projeto, não é esse. Não dá pra saber se esse trabalho existe de verdade.'",
  "- Grava a análise SEMPRE nos nomes do contrato do painel: analise.conclusao, analise.bom e analise.ruim. Análise gravada só como explanation/goodPoints/badPoints aparece incompleta no painel, porque ele lê só analise.bom, analise.ruim e analise.conclusao. Os campos antigos são espelho e o servidor preenche a partir do contrato.",
  "- analise.conclusao é só o resumo, no máximo 2 frases curtas: o que é o trabalho e a conclusão em uma frase ('não vale porque tem muita gente disputando e ele não disse quanto quer pagar'). Os motivos um por um vão nos pontos a favor e contra, não espremidos na conclusão.",
  "- analise.bom ('O que está a favor') e analise.ruim ('O que está contra') são OBRIGATÓRIOS em toda análise, os dois lados sempre, mesmo quando o veredito é claro: quem lê quer saber por que sim E por que não antes de decidir. Um motivo por linha, de 1 a 4 linhas por lado, cada linha uma frase curta com o fato e o que ele muda: 'Já tem 37 pessoas disputando, então a chance de ele ler a nossa proposta é pequena.' NUNCA junta três motivos numa frase só com vírgulas ('tem 37 disputando, não disse o preço e pede exemplo de 3D'); cada motivo ganha a própria linha. Número sempre traduzido e com a data em que foi conferido: 'já tem 50 pessoas disputando', 'o cliente não entra na plataforma desde [data conferida]'.",
  "- Ponto a favor/contra só com fato que tu conferiu (preço dito ou não dito, quantas propostas já tem, se o cliente entra na plataforma, se você já fez algo parecido pra mostrar, prazo, pagamento recorrente ou único). Se um lado não tiver nada de verdade, escreve exatamente 'Nada a favor que eu tenha visto.' ou 'Nada contra que eu tenha visto.' Nunca inventa motivo pra preencher o lado vazio, e nunca repete o veredito como se fosse motivo ('não vale a pena' não é ponto contra).",
  "- verdict é uma palavra só: 'propor' (vale a pena), 'conferir_antes' (não aprova ainda, falta confirmar uma coisa) ou 'nao_propor' (não vale a pena). O cartão mostra o veredito grande, então analise.conclusao, analise.bom, analise.ruim e nextAction têm que combinar com ele: se o veredito é nao_propor, os pontos contra têm que deixar óbvio por que ele pesa mais que os a favor, e o contrário no propor.",
  "- Se falta conferir alguma coisa, NUNCA escreve só 'confira isso'. checkLabel diz exatamente o que olhar (ex.: 'Abrir o link e ver se o título é clínica de estética') e checkUrl é a rota direta: o link exato do projeto, do e-mail ou da página onde confere. Sem rota direta possível, confere tu mesmo antes de devolver; só pede pro dono do painel o que só ele consegue decidir; conferir em plataforma é na nuvem, nunca esperando o computador dele.",
  "- nextAction é uma frase só, dizendo o que fazer agora ou o que acontece se ele aprovar. Sem lista de critérios, sem nota solta: a nota vai no score e o cartão traduz ('chance boa/média/fraca').",
].join("\n");

const REGRAS_ENVIO = [
  "Regras duras do dono do painel, sem exceção:",
  "- Envio em 99Freelas/Workana/LinkedIn é NA NUVEM, pelo navegador da nuvem do Muse, com a sessão/login salvo da conta dele. NUNCA depende do computador dele e nunca espera máquina dele abrir. Se a sessão da nuvem tiver caído, entra de novo pelo login salvo; nunca pede senha no chat. Se a plataforma travar com código/captcha que só ele resolve, grava 'erro' dizendo exatamente esse passo na nuvem, sem mandar ele abrir computador nenhum.",
  "- Falha passageira (plataforma fora, sessão caída, página não carregou, envio não confirmou) NÃO vira erro final nem espera ele clicar: grava sendStatus 'aguardando_nuvem' e o painel tenta de novo sozinho, com espera crescente entre tentativas. 'erro' é só pra o que precisa de decisão dele (sem valor, sem link, código/captcha, cota sem hora de liberação).",
  "- Nunca compra crédito, conexão, plano nem impulsiona. Se a cota do plano gratuito não permitir, grava 'erro' explicando, sem gastar.",
  "- Limites saudáveis: 99Freelas conforme a cota do plano da conta (no plano Free, no máximo 1 proposta/dia; se não souber o plano, trata como Free); Workana conforme a cota semanal do plano; LinkedIn conta nova 5-10 convites/dia. Se enviar agora estourar o limite do dia ou o projeto ainda estiver em exclusividade, agenda SÓ na liberação real que a plataforma mostrar (dia e hora exatos), gravando scheduledFor e liberacao_em nesse horário: o painel dispara o envio sozinho quando chegar a hora. NUNCA inventa horário padrão tipo 'amanhã às 09:00': isso não é liberação nenhuma e confunde quem usa o painel. Se a plataforma não mostrar a hora exata da liberação, grava 'erro' dizendo isso em palavras simples, sem agendar horário chutado.",
  "- NUNCA cria agendamento externo (cron) pra enviar depois: isso já falhou e deixou proposta pronta sem envio marcado. Agendar é só gravar sendStatus 'agendado' + scheduledFor ('AAAA-MM-DDTHH:MM', no fuso configurado no painel) chamando saveProposalResult. O painel confere de 5 em 5 minutos e, na hora combinada, manda enviar pela nuvem.",
  "- Antes de enviar, confere na plataforma se já existe proposta tua enviada pra esse projeto. Se já tiver, NÃO envia de novo: só grava 'enviado' com a data que a plataforma mostra.",
  "- Proposta em português, tratando por 'você', sem travessão, com faixa de valor, valor recorrente (se o serviço tiver) e prazo quando a análise tiver esses números. Nunca inventa preço: usa a faixa da análise/aprovação; sem faixa definida, prepara o texto e grava 'erro' pedindo o valor no painel.",
  "- Não guarda nome, telefone nem conversa de lead no painel.",
  "- A nota do cartão (workflowNote) é lida pelo dono do painel, que não é técnico e precisa saber se a proposta foi enviada ou não. Ela começa sempre com 'Foi enviada em DD/MM/AAAA às HH:MM.' ou 'Ainda não foi enviada: <motivo em palavras simples>.', tem no máximo 2 frases curtas e nunca usa jargão de bastidor (cron, chat dono, CLI, execução, spawn). Se algo falhou, diz o que ele pode fazer no painel: 'Ainda não foi enviada: não consegui agendar. Clica em Enviar agora ou agenda de novo no cartão.'",
].join("\n");

type OppRow = typeof schema.opportunities.$inferSelect;

/**
 * scheduledFor é "AAAA-MM-DDTHH:MM" no fuso configurado no painel
 * (padrão America/Sao_Paulo). Converte pra instante pra saber se chegou
 * a hora do envio, sem assumir UTC-3 fixo: cliente de outro fuso
 * agenda na hora dele.
 */
function scheduledMs(scheduledFor: string | null, fuso = FUSO_PADRAO): number | null {
  if (!scheduledFor) return null;
  const m = scheduledFor.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number) as unknown as number[];
  if ([y, mo, d, h, mi].some((n) => n === undefined || Number.isNaN(n))) return null;
  const utcGuess = Date.UTC(y!, mo! - 1, d!, h!, mi!);
  try {
    // Deslocamento do fuso nesse instante, via Intl (sem tabela fixa).
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: fusoValido(fuso) ? fuso : FUSO_PADRAO,
      hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(utcGuess));
    const get = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? "0");
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    return utcGuess - (asUtc - utcGuess);
  } catch {
    return utcGuess + 3 * 60 * 60 * 1000;
  }
}

/** Agora como "AAAA-MM-DDTHH:MM" no fuso do painel (só para a nota do cartão de teste). */
function agoraNoFuso(fuso: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: fusoValido(fuso) ? fuso : FUSO_PADRAO,
    hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour") === "24" ? "00" : get("hour")}:${get("minute")}`;
}

function fmtScheduled(scheduledFor: string): string {
  const m = scheduledFor.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]} às ${m[4]}:${m[5]}` : scheduledFor;
}

function notaAgendado(scheduledFor: string): string {
  return `Ainda não foi enviada: texto pronto e envio agendado para ${fmtScheduled(scheduledFor)}. Na hora eu envio pela nuvem e aviso aqui.`;
}

/**
 * Fila na nuvem: tentativa que falha por motivo passageiro
 * volta pra fila sozinha, com espera crescente, até o teto. Passou do
 * teto, vira erro com o passo exato; nunca fica esperando outra
 * máquina ou clique dele pra tentar de novo.
 */
const MAX_TENTATIVAS_NUVEM = 8;
const ESPERA_NUVEM_MIN = [5, 15, 30, 60, 120, 240, 360];
function proximaTentativaEm(tentativas: number): string {
  const min = ESPERA_NUVEM_MIN[Math.min(Math.max(tentativas - 1, 0), ESPERA_NUVEM_MIN.length - 1)] ?? 360;
  return new Date(Date.now() + min * 60 * 1000).toISOString();
}
function notaFilaNuvem(): string {
  return "Ainda não foi enviada: está na fila da nuvem e tento de novo sozinho em poucos minutos.";
}
/** Nota antiga de agente que ainda fala em Chrome vira nuvem na leitura. */
/** Nota antiga que manda abrir Chrome/esperar máquina dele. */
function notaDependeDeChrome(nota: string): boolean {
  return /abre o chrome|chrome[^.]{0,60}(inacessível|não estava acessível|fechado|não respondeu)|esperando[^.]{0,30}chrome|aguardando o chrome|numa das máquinas/i.test(
    nota,
  );
}
function limparNotaEnvio(nota: string): string {
  if (notaDependeDeChrome(nota)) return notaFilaNuvem();
  return nota
    .replace(/sem depender do a nuvem nem do notebook/gi, "sem depender de Chrome nem de notebook")
    .replace(/pelo teu Chrome( físico)?/gi, "pela nuvem")
    .replace(/esperando (o )?teu Chrome/gi, "na fila da nuvem")
    .replace(/aguardando_chrome/g, "aguardando_nuvem");
}

/** Instrução da tarefa que envia de verdade (agora ou na hora combinada). */
function sendTaskMessage(opp: OppRow, intro: string): string {
  return [
    intro,
    ``,
    `Oportunidade id ${opp.id}: "${opp.title}" (${opp.platform}).`,
    opp.sourceUrl
      ? `Link: ${opp.sourceUrl}`
      : `Sem link guardado: encontra o projeto pelo título no e-mail (pessoal e da empresa) e na plataforma antes de enviar.`,
    opp.valueMin != null
      ? `Faixa aprovada: R$ ${opp.valueMin}${opp.valueMax != null && opp.valueMax !== opp.valueMin ? ` a R$ ${opp.valueMax}` : ""}. Campo da proposta: o piso da faixa.`
      : `Sem faixa de valor definida ainda.`,
    opp.explanation ? `Análise/contexto: ${opp.explanation}` : ``,
    opp.goodPoints ? `O que está a favor (usa na proposta, sem inventar):\n${opp.goodPoints}` : ``,
    opp.badPoints ? `O que está contra (não promete o que não dá):\n${opp.badPoints}` : ``,
    rascunhoOf(opp).trim()
      ? `Texto da proposta já aprovado (rascunho do cartão), usa este:\n${rascunhoOf(opp)}`
      : `O texto ainda não foi preparado: prepara seguindo as regras abaixo e já envia na mesma tarefa.`,
    ``,
    REGRAS_ENVIO,
    ``,
    opp.liberacaoEm
      ? `Liberação real gravada no cartão: ${fmtScheduled(opp.liberacaoEm)}. Antes dessa hora a plataforma não deixa enviar.`
      : `Liberação real ainda não gravada neste cartão: se a plataforma mostrar exclusividade ou cota com dia e hora de liberação, grava esse horário exato em liberacao_em na entrega. Nunca inventa 'amanhã às 09:00'.`,
    `Entrega chamando saveProposalResult com id ${opp.id}, proposalText (texto final), sendStatus ('enviado' só com confirmação da plataforma; 'agendado' com scheduledFor e liberacao_em na liberação real se exclusividade/cota mandar esperar; 'aguardando_nuvem' se a falha for passageira (o painel tenta de novo sozinho); 'erro' só se precisar de decisão dele, com o motivo) e workflowNote começando com 'Foi enviada em DD/MM/AAAA às HH:MM.' ou 'Ainda não foi enviada: <motivo simples>.', no máximo 2 frases, sem jargão de bastidor.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * O painel é dono do agendamento: aprovar e
 * agendar só guarda o horário no cartão. Esta conferência roda de 5 em
 * 5 minutos (cron do painel + junto da atualização) e, quando chega a
 * hora combinada, dispara o envio pela nuvem. Antes o agente
 * tentava criar um agendamento externo, falhava sem chat dono e a
 * proposta pronta ficava sem envio marcado.
 *
 * Também destrava o que ficou pendurado: envio que nunca voltou
 * ('enviando'/'preparando' velho) e a fila 'aguardando_nuvem' (e o
 * legado 'aguardando_chrome'), que tenta de novo sozinha com espera
 * crescente, sem depender de máquina nenhuma do dono. A tarefa
 * confere na plataforma antes de enviar,
 * então repetir não manda proposta duas vezes.
 */
/** Etapas em que a proposta já saiu: status do envio tem que dizer o mesmo. */
const ETAPAS_ENVIADAS = ["proposta_enviada", "respondeu", "reuniao", "fechado", "sem_resposta"];

/**
 * Etapa e status do envio contando a mesma história (bloqueador de
 * aprovar aceitava cartão em qualquer estado e etapa/status
 * divergiam). Devolve os campos de envio coerentes com a etapa nova.
 */
function envioCoerenteComEtapa(
  stage: string,
  atual: { sendStatus: string; scheduledFor: string | null },
): { sendStatus: OppRow["sendStatus"]; scheduledFor: string | null } {
  if (ETAPAS_ENVIADAS.includes(stage)) {
    return { sendStatus: "enviado", scheduledFor: atual.scheduledFor };
  }
  if (stage === "descartado" || stage === "aguardando_decisao") {
    // Descartado não dispara envio agendado; de volta pra decisão, idem.
    return { sendStatus: "nao_agendado", scheduledFor: null };
  }
  // proposta_preparada: mantém o que estava, salvo "enviado" velho.
  if (atual.sendStatus === "enviado") return { sendStatus: "nao_agendado", scheduledFor: null };
  return { sendStatus: atual.sendStatus as OppRow["sendStatus"], scheduledFor: atual.scheduledFor };
}

/**
 * Destrava cartão preso sem saída:
 * analisando pra sempre, preparando sem texto e agendado sem horário
 * viram erro com o caminho de volta no próprio cartão. Roda na
 * conferência de 5 min e ao abrir o painel.
 */
async function unstickCards(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  const rows = await db.select().from(schema.opportunities);
  for (const opp of rows) {
    const idade = now - opp.updatedAt.getTime();
    let patch: Partial<OppRow> | null = null;
    // Etapa e envio brigando (ex.: aguardando decisão mas esperando
    // Chrome): a aprovação já aconteceu, então a etapa sobe pra
    // preparada/enviada e o cartão para de oferecer aprovação inicial
    // em dobro. Voltar pra decisão de propósito passa pelo setStage,
    // que limpa o status do envio junto.
    if (opp.stage === "aguardando_decisao" && opp.sendStatus === "enviado") {
      patch = { stage: "proposta_enviada", conferenciaPedidaEm: null };
    } else if (
      opp.stage === "aguardando_decisao" &&
      ["preparando", "agendado", "enviando", "aguardando_chrome", "aguardando_nuvem", "erro"].includes(opp.sendStatus)
    ) {
      patch = { stage: "proposta_preparada", conferenciaPedidaEm: null };
    } else if (opp.stage === "proposta_preparada" && opp.sendStatus === "enviado") {
      patch = { stage: "proposta_enviada" };
    }
    if (opp.analysisStatus === "analisando" && idade > 45 * 60 * 1000) {
      patch = {
        analysisStatus: "erro",
        workflowNote:
          "A análise não voltou. Clica em Analisar de novo no cartão que eu tento outra vez.",
      };
    } else if (opp.stage === "proposta_preparada" && opp.sendStatus === "agendado" && !opp.scheduledFor) {
      patch = {
        sendStatus: "erro",
        workflowNote:
          "Ainda não foi enviada: ficou agendada sem dia e hora. Agenda de novo no cartão.",
      };
    } else if (
      opp.stage === "proposta_preparada" &&
      opp.sendStatus === "preparando" &&
      !rascunhoOf(opp).trim() &&
      idade > 45 * 60 * 1000
    ) {
      patch = {
        sendStatus: "erro",
        workflowNote:
          "Ainda não foi enviada: a preparação do texto não voltou. Clica em Enviar agora ou agenda de novo no cartão.",
      };
    }
    // Legado esperando Chrome entra na fila da nuvem na hora, e fila
    // que já tentou demais vira erro com o passo exato (não fica
    // tentando pra sempre nem esperando máquina dele).
    if (
      opp.stage === "proposta_preparada" &&
      (opp.sendStatus === "erro" || opp.sendStatus === "aguardando_chrome") &&
      notaDependeDeChrome(opp.workflowNote)
    ) {
      // Cartão que só estava parado esperando máquina dele entra na
      // fila da nuvem e tenta de novo já, sem ele abrir nada.
      patch = {
        ...patch,
        sendStatus: "aguardando_nuvem",
        nextRetryAt: new Date().toISOString(),
        workflowNote: notaFilaNuvem(),
      };
    } else if (notaDependeDeChrome(opp.workflowNote) || opp.workflowNote.includes("do a nuvem")) {
      // Outra etapa (ex.: descartado): só reescreve a nota, sem
      // reativar envio nenhum. Nenhum cartão manda abrir Chrome.
      patch = {
        ...patch,
        workflowNote:
          opp.stage === "descartado"
            ? "Ainda não foi enviada: o cartão foi descartado e não está na fila. Envio novo é pela nuvem."
            : limparNotaEnvio(opp.workflowNote),
      };
    }
    if (opp.sendStatus === "aguardando_chrome" && opp.stage === "proposta_preparada" && !patch?.sendStatus) {
      patch = { ...patch, sendStatus: "aguardando_nuvem", nextRetryAt: null, workflowNote: notaFilaNuvem() };
    } else if (
      opp.sendStatus === "aguardando_nuvem" &&
      opp.sendAttempts >= MAX_TENTATIVAS_NUVEM
    ) {
      patch = {
        ...patch,
        sendStatus: "erro",
        nextRetryAt: null,
        workflowNote:
          "Ainda não foi enviada: tentei várias vezes pela nuvem e a plataforma não deixou. Confere o login da conta na nuvem e clica em Enviar agora no cartão.",
      };
    }
    if (patch) {
      await db
        .update(schema.opportunities)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(schema.opportunities.id, opp.id));
    }
  }
}

async function dispatchDueSends(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  await unstickCards(ctx);
  const { fuso } = await readConfig(ctx);
  const now = Date.now();
  const rows = await db
    .select()
    .from(schema.opportunities)
    .where(eq(schema.opportunities.stage, "proposta_preparada"));
  // Destrava cartão preso em "preparando" com o texto já pronto: com
  // horário futuro vira agendado na hora; sem horário, volta a mostrar
  // os botões de enviar/agendar. Aprovar não pode ficar pendurado
  // nesse aviso.
  for (const opp of rows) {
    if (opp.sendStatus !== "preparando" || !rascunhoOf(opp).trim()) continue;
    const at = scheduledMs(opp.scheduledFor, fuso);
    if (opp.scheduledFor && at !== null && at > now) {
      await db
        .update(schema.opportunities)
        .set({
          sendStatus: "agendado",
          workflowNote: notaAgendado(opp.scheduledFor),
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, opp.id));
      opp.sendStatus = "agendado";
    } else if (!opp.scheduledFor) {
      await db
        .update(schema.opportunities)
        .set({
          sendStatus: "nao_agendado",
          workflowNote:
            "Ainda não foi enviada: texto pronto. Envia agora ou agenda um dia e hora no cartão.",
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, opp.id));
      opp.sendStatus = "nao_agendado";
    }
  }

  // Sem folga escondida: a folga antiga de 10
  // minutos fazia o envio sair 10 a 15 minutos depois da hora combinada.
  // Agora dispara na hora marcada (a conferência roda de 5 em 5 minutos)
  // e a tarefa confere na plataforma antes de enviar, sem mandar em dobro.
  // Cartão de teste não ocupa vaga dos envios de verdade: sai antes do
  // corte de 3 por conferência e é tratado à parte, sem agente.
  const testesNaHora = rows.filter(
    (opp) =>
      ehCartaoTeste(opp) &&
      opp.sendStatus === "agendado" &&
      (scheduledMs(opp.scheduledFor, fuso) ?? Infinity) <= now,
  );
  const due = rows
    .filter((opp) => !ehCartaoTeste(opp))
    .filter((opp) => {
      const at = scheduledMs(opp.scheduledFor, fuso);
      const ageMs = now - opp.updatedAt.getTime();
      if (opp.sendStatus === "agendado") return at !== null && at <= now;
      // Fila da nuvem: tenta de novo sozinha quando chega a hora da
      // próxima tentativa (espera crescente), sem clique e sem máquina
      // dele. Legado aguardando_chrome entra na mesma fila.
      if (opp.sendStatus === "aguardando_nuvem" || opp.sendStatus === "aguardando_chrome") {
        if (opp.sendAttempts >= MAX_TENTATIVAS_NUVEM) return false;
        if (at !== null && at > now) return false;
        const retryMs = opp.nextRetryAt ? Date.parse(opp.nextRetryAt) : NaN;
        return Number.isNaN(retryMs) ? ageMs > 5 * 60 * 1000 : retryMs <= now;
      }
      if (opp.sendStatus === "enviando") return ageMs > 20 * 60 * 1000;
      if (opp.sendStatus === "preparando")
        return (
          at !== null &&
          at <= now &&
          (rascunhoOf(opp).trim().length > 0 || ageMs > 20 * 60 * 1000)
        );
      return false;
    })
    .sort((a, b) => (scheduledMs(a.scheduledFor, fuso) ?? 0) - (scheduledMs(b.scheduledFor, fuso) ?? 0))
    .slice(0, 3);

  let dispatched = 0;
  for (const opp of testesNaHora) {
    // Cartão de teste: chegou a hora e nada sai. Marca como enviado de
    // mentira, sem agente.
    await db
      .update(schema.opportunities)
      .set({
        stage: "proposta_enviada",
        sendStatus: "enviado",
        nextRetryAt: null,
        workflowNote: notaTesteEnviado(fmtScheduled(agoraNoFuso(fuso))),
        updatedAt: new Date(),
      })
      .where(eq(schema.opportunities.id, opp.id));
    dispatched += 1;
  }
  for (const opp of due) {
    // Defesa a mais: o caminho que chama agente nunca recebe cartão de teste.
    if (ehCartaoTeste(opp)) continue;
    // Reivindica o cartão antes de disparar: se outra conferência rodar
    // ao mesmo tempo, só uma ganha e o envio não sai em dobro.
    const claimed = await db
      .update(schema.opportunities)
      .set({
        sendStatus: "enviando",
        sendAttempts: opp.sendAttempts + 1,
        nextRetryAt: null,
        workflowNote:
          "Ainda não foi enviada: enviando pela nuvem agora.",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.opportunities.id, opp.id),
          eq(schema.opportunities.sendStatus, opp.sendStatus),
          eq(schema.opportunities.updatedAt, opp.updatedAt),
        ),
      )
      .returning();
    if (claimed.length === 0) continue;

    const result = await ctx.agent
      .spawnTask(
        sendTaskMessage(
          opp,
          `Chegou a hora de enviar esta proposta aprovada pelo Dashboard do Modo Proativo. Envia agora, PELA NUVEM (navegador da nuvem, login salvo), sem depender do computador dele e sem pedir nada no chat. Responde em português.`,
        ),
        { expectsAction: "saveProposalResult", dedupeKey: `envio-${opp.id}-${Date.now()}` },
      )
      .catch(() => ({ ok: false as const, error: "spawn falhou" }));
    if (!result.ok) {
      // Não conseguiu nem começar: volta pra fila da nuvem com hora da
      // próxima tentativa. A conferência de 5 min tenta de novo sozinha.
      await db
        .update(schema.opportunities)
        .set({
          sendStatus: "aguardando_nuvem",
          nextRetryAt: proximaTentativaEm(opp.sendAttempts + 1),
          workflowNote: notaFilaNuvem(),
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, opp.id));
      continue;
    }
    dispatched += 1;
  }
  if (dispatched > 0) ctx.invalidateQueries();
  return dispatched;
}

/** Hoje ("AAAA-MM-DD") no fuso configurado no painel. */
function hojeNoFuso(fuso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: fusoValido(fuso) ? fuso : FUSO_PADRAO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Tarefas sem duplicar e sem ficar pendurada (regra:
 * "a tarefa duplicada não nasce, a tarefa resolvida pelo fato fecha
 * sozinha e o que o agente pode conferir ele confira e feche").
 *
 * Diagnóstico na lista real (97 tarefas, 44 pendentes):
 * a atualização de 5 em 5 minutos criava a mesma tarefa com outra
 * frase a cada rodada (aquecimento 12 vezes, fila do 99Freelas 5,
 * BuscaFreelas 4) porque a trava antiga só pegava título idêntico no
 * mesmo dia; tarefa de decidir/enviar duplicava o cartão e continuava
 * pendente depois de a proposta sair ou ser agendada; e tarefa de
 * conferir criada hoje só era conferida quando vencia, no dia
 * seguinte. Três correções, todas no servidor:
 * 1. Criar tarefa (addTask e saveRefresh) compara o assunto, não a
 *    frase: mesma tarefa pendente (qualquer dia) ou já feita no dia
 *    não nasce de novo; pendente antiga só muda pra hoje.
 * 2. reconcileTasks fecha sozinha a duplicada e a que o fato no
 *    painel já resolveu (proposta enviada/agendada, cartão
 *    descartado, análise pronta, decisão que já está no cartão).
 *    Fechar tarefa nunca apaga cartão, proposta nem agendamento.
 * 3. O que o agente pode conferir ele confere sem esperar vencer:
 *    tarefa de conferir/analisar de hoje entra na conferência na
 *    hora, atrasada continua entrando, erro tenta de novo em 30 min
 *    e precisa_decisao velha é reconferida (o fato pode ter mudado).
 */
type TaskRow = typeof schema.dayTasks.$inferSelect;

/** Palavras que não distinguem uma tarefa da outra. */
const TAREFA_IGNORAR = new Set(
  (
    "a o as os de do da dos das em no na nos nas para pra por com sem que e ou se ao aos " +
    "um uma uns umas hoje amanha ontem agora ja ainda nao so mais menos quando antes depois " +
    "sobre entre ate desde ele ela tu teu tua seu sua isso esse essa este esta foi ser pelo " +
    "pela pelos pelas num numa lhe me te vez volta " +
    // Verbos e moldes que a atualização repete em toda tarefa: o que
    // distingue é o assunto (academias x atendimento), não o molde
    // ("decidir o projeto que chegou: conferir e aprovar ou descartar").
    "decidir conferir verificar analisar aprovar ajustar descartar chegou chegaram projeto " +
    "projetos novo nova nota rascunho pronto pronta link envio enviar agendado agendada " +
    "marcado marcada proposta propostas painel enviada enviado 99freelas tarefa tarefas dia"
  ).split(" "),
);

/** Assunto da tarefa: palavras que distinguem, sem data, hora nem molde. */
function assuntoTarefa(titulo: string): Set<string> {
  const limpo = titulo
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, " ")
    .replace(/\b\d{1,2}h\d{0,2}\b/g, " ")
    .replace(/\b\d{1,2}:\d{2}\b/g, " ");
  const assunto = new Set<string>();
  for (const palavra of limpo.match(/[a-z0-9]+/g) ?? []) {
    if (TAREFA_IGNORAR.has(palavra) || /^\d+$/.test(palavra) || palavra.length <= 1) continue;
    // Plural simples não é tarefa nova: contas = conta, pedidos = pedido.
    assunto.add(palavra.length > 3 && palavra.endsWith("s") ? palavra.slice(0, -1) : palavra);
  }
  return assunto;
}

/** Duas tarefas são a mesma? Assunto parecido, não frase idêntica. */
function mesmaTarefa(a: string, b: string): boolean {
  const aa = assuntoTarefa(a);
  const bb = assuntoTarefa(b);
  if (aa.size === 0 || bb.size === 0) {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  let comuns = 0;
  for (const palavra of aa) if (bb.has(palavra)) comuns += 1;
  if (comuns < 3) {
    // Assunto curto idêntico (ex.: "Aquecimento Instagram") também é a mesma.
    return comuns === aa.size && comuns === bb.size;
  }
  const jaccard = comuns / (aa.size + bb.size - comuns);
  const contencao = comuns / Math.min(aa.size, bb.size);
  return jaccard >= 0.4 || contencao >= 0.7;
}

/** Plataformas compatíveis pra duplicata: Instagram é uma família só. */
function plataformaCompativel(a: string, b: string): boolean {
  const familia = (p: string) => (/instagram/i.test(p) ? "instagram" : p.trim().toLowerCase());
  const fa = familia(a);
  const fb = familia(b);
  return !fa || !fb || fa === fb;
}

/**
 * Cria tarefa sem duplicar: se já existe a mesma pendente (qualquer
 * dia) ou feita no mesmo dia, devolve a que existe e não cria outra.
 * Pendente antiga ganha a data nova (é a tarefa de hoje, não outra).
 */
async function inserirTarefaSemDuplicar(
  ctx: Ctx,
  task: { title: string; date: string; platform: string },
): Promise<{ id: number; criada: boolean }> {
  const db = ctx.db<typeof schema>();
  const existentes = await db
    .select()
    .from(schema.dayTasks)
    .orderBy(asc(schema.dayTasks.date), asc(schema.dayTasks.id));
  const dup = existentes.find(
    (t) =>
      plataformaCompativel(t.platform, task.platform) &&
      mesmaTarefa(t.title, task.title) &&
      (!t.done || t.date === task.date),
  );
  if (dup) {
    if (!dup.done && dup.date < task.date) {
      await db
        .update(schema.dayTasks)
        .set({ date: task.date })
        .where(eq(schema.dayTasks.id, dup.id));
    }
    return { id: dup.id, criada: false };
  }
  const [row] = await db.insert(schema.dayTasks).values(task).returning();
  if (!row) throw new Error("Não consegui salvar a tarefa.");
  return { id: row.id, criada: true };
}

/** Que tipo de fato a tarefa cobra: envio, decisão, análise ou outra coisa. */
function tipoTarefa(titulo: string): "envio" | "decisao" | "analise" | "outra" {
  const t = titulo
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  // Responder cliente é trabalho real, nunca fecha pelo estado do cartão.
  if (/responder|resposta ao|pergunta d/.test(t)) return "outra";
  if (/enviar|envio|agendad|marcad[oa] para|libera|sa[iu]u|chrome/.test(t)) return "envio";
  if (/decidir|marcar horario|aprovar|descartar|olhar a lista|fila/.test(t)) return "decisao";
  if (/analisar|conferir|verificar|quantas propostas|historico/.test(t)) return "analise";
  return "outra";
}

/** Cartões que a tarefa cita pelo assunto (palavras distintivas do título). */
function cartoesCitados(titulo: string, opps: OppRow[]): OppRow[] {
  const assunto = assuntoTarefa(titulo);
  return opps.filter((opp) => {
    const doCartao = assuntoTarefa(opp.title);
    if (doCartao.size === 0) return false;
    let comuns = 0;
    for (const palavra of doCartao) if (assunto.has(palavra)) comuns += 1;
    if (comuns >= 2 && comuns / doCartao.size >= 0.4) return true;
    // Uma palavra só, mas inconfundível (ORION, contabilidade): vale
    // se nenhum outro cartão tiver essa palavra no título.
    if (comuns === 1) {
      const palavra = [...doCartao].find((p) => assunto.has(p)) ?? "";
      return (
        palavra.length >= 6 &&
        opps.filter((o) => assuntoTarefa(o.title).has(palavra)).length === 1
      );
    }
    return false;
  });
}

/**
 * O fato no painel já resolveu esta tarefa? Devolve a nota de
 * fechamento ou null. Só fecha tarefa que cobra envio, decisão ou
 * análise de cartão cujo estado já é esse fato; tarefa agregada
 * (fila, vários projetos) só fecha se todos os cartões citados já
 * estiverem resolvidos. Nunca mexe no cartão nem no agendamento.
 */
function tarefaResolvidaPeloFato(task: TaskRow, opps: OppRow[], hoje: string): string | null {
  const tipo = tipoTarefa(task.title);
  if (tipo === "outra") return null;
  const citados = cartoesCitados(task.title, opps);
  if (citados.length === 0) return null;
  const dia = `${hoje.slice(8, 10)}/${hoje.slice(5, 7)}/${hoje.slice(0, 4)}`;
  const resolvido = (opp: OppRow): string | null => {
    if (ETAPAS_ENVIADAS.includes(opp.stage) || opp.sendStatus === "enviado") {
      return `a proposta de "${opp.title}" já foi enviada`;
    }
    if (opp.stage === "descartado") return `o cartão "${opp.title}" já foi descartado`;
    if (
      opp.stage === "proposta_preparada" &&
      (opp.sendStatus === "agendado" || opp.sendStatus === "enviando" || opp.sendStatus === "aguardando_nuvem") &&
      tipo !== "analise"
    ) {
      return opp.scheduledFor
        ? `o envio de "${opp.title}" já está agendado para ${fmtScheduled(opp.scheduledFor)} e sai sozinho pelo painel`
        : `o envio de "${opp.title}" já está na fila da nuvem e sai sozinho pelo painel`;
    }
    if (tipo === "decisao" && (opp.stage === "aguardando_decisao" || opp.stage === "proposta_preparada")) {
      return `a decisão de "${opp.title}" já está no cartão dele no painel`;
    }
    if (tipo === "analise" && (opp.analysisStatus === "pronta" || opp.score !== null)) {
      return `o cartão "${opp.title}" já está analisado${opp.score !== null ? `, nota ${opp.score} de 10` : ""}`;
    }
    return null;
  };
  const motivos = citados.map(resolvido);
  if (motivos.some((m) => m === null)) return null;
  return `Fechei sozinho em ${dia}: ${motivos.join("; ")}. Nada foi apagado nem enviado por causa desta tarefa.`;
}

/**
 * Limpa a lista sem apagar nada: fecha duplicada pendente (fica a
 * que tem mais informação) e tarefa que o fato já resolveu. Roda ao
 * abrir o painel, na conferência de 5 min e depois de gravar
 * atualização. Devolve quantas fechou.
 */
async function reconcileTasks(ctx: Ctx, hoje: string): Promise<number> {
  const db = ctx.db<typeof schema>();
  const [tasks, opps] = await Promise.all([
    db.select().from(schema.dayTasks).orderBy(asc(schema.dayTasks.date), asc(schema.dayTasks.id)),
    db.select().from(schema.opportunities),
  ]);
  const pendentes = tasks.filter((t) => !t.done);
  const fechar = new Map<number, string>();
  const dia = `${hoje.slice(8, 10)}/${hoje.slice(5, 7)}/${hoje.slice(0, 4)}`;

  // 1) Fato resolvido fecha sozinho.
  for (const task of pendentes) {
    const nota = tarefaResolvidaPeloFato(task, opps, hoje);
    if (nota) fechar.set(task.id, nota);
  }

  // 2) Duplicada pendente: fica uma só, a com mais informação
  // (decisão conferida > erro conferido > conferindo > sem nota;
  // depois a mais recente). A que fica ganha a data mais nova do
  // grupo, pra tarefa de hoje não parecer atrasada.
  const restantes = pendentes.filter((t) => !fechar.has(t.id));
  const peso = (t: TaskRow) =>
    (t.checkStatus === "precisa_decisao" ? 30 : t.checkStatus === "erro" ? 20 : t.checkStatus === "conferindo" ? 10 : 0) +
    (t.checkNote ? 5 : 0);
  const grupos: TaskRow[][] = [];
  for (const task of restantes) {
    const grupo = grupos.find((g) =>
      g.some((t) => plataformaCompativel(t.platform, task.platform) && mesmaTarefa(t.title, task.title)),
    );
    if (grupo) grupo.push(task);
    else grupos.push([task]);
  }
  for (const grupo of grupos) {
    if (grupo.length < 2) continue;
    const ordenado = [...grupo].sort(
      (a, b) => peso(b) - peso(a) || b.date.localeCompare(a.date) || a.id - b.id,
    );
    const fica = ordenado[0];
    if (!fica) continue;
    const dataNova = grupo.map((t) => t.date).sort().at(-1) ?? fica.date;
    if (dataNova > fica.date) {
      await db.update(schema.dayTasks).set({ date: dataNova }).where(eq(schema.dayTasks.id, fica.id));
    }
    for (const dup of ordenado.slice(1)) {
      fechar.set(
        dup.id,
        `Fechei sozinho em ${dia}: é a mesma tarefa de "${fica.title}", que continua na lista. Duplicada não fica.`,
      );
    }
  }

  for (const [id, nota] of fechar) {
    await db
      .update(schema.dayTasks)
      .set({ done: true, checkStatus: "", checkNote: nota, checkStartedAt: null })
      .where(and(eq(schema.dayTasks.id, id), eq(schema.dayTasks.done, false)));
  }
  if (fechar.size > 0) ctx.invalidateQueries();
  return fechar.size;
}

/** Tarefa que o agente confere sozinho: conferir/analisar, mesmo sendo de hoje. */
function tarefaConferivel(task: TaskRow): boolean {
  const t = task.title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  return /^(conferir|verificar|analisar|confirmar|checar)\b/.test(t) || tipoTarefa(task.title) === "analise";
}

/**
 * Manda o agente conferir e fechar o que ele pode conferir, sem
 * pedir nada no chat. Entra: atrasada pendente (qualquer tipo),
 * tarefa de conferir de hoje, erro há mais de 30 min e
 * precisa_decisao há mais de 6h (o fato pode ter mudado e ela fecha
 * sozinha na reconferência). Com `todas`, entra toda pendente de
 * hoje ou atrasada: é a limpeza da lista atual. A entrega é
 * saveTaskChecks (feita, precisa_decisao ou nao_consegui).
 */
async function dispatchCheckableTasks(
  ctx: Ctx,
  today: string,
  opcoes: { todas?: boolean; limite?: number } = {},
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const config = await readConfig(ctx);
  const now = Date.now();
  const rows = await db
    .select()
    .from(schema.dayTasks)
    .orderBy(asc(schema.dayTasks.date), asc(schema.dayTasks.id));
  const candidatas = rows
    .filter((t) => {
      if (t.done || !t.date || t.date > today) return false;
      const desde = t.checkStartedAt ? Date.parse(t.checkStartedAt) : NaN;
      const idade = Number.isNaN(desde) ? Infinity : now - desde;
      // Conferindo há mais de 45 min sem voltar = conferência morreu.
      if (t.checkStatus === "conferindo") return idade > 45 * 60 * 1000;
      if (opcoes.todas) return true;
      if (t.checkStatus === "precisa_decisao") return idade > 6 * 60 * 60 * 1000;
      if (t.checkStatus === "erro") return idade > 30 * 60 * 1000;
      return t.date < today || tarefaConferivel(t);
    })
    .slice(0, opcoes.limite ?? 12);
  if (candidatas.length === 0) return 0;

  // Reivindica antes de disparar: abrir o painel em dois lugares ou a
  // conferência de 5 min rodando junto não manda conferir em dobro.
  const startedAt = new Date().toISOString();
  const claimed: TaskRow[] = [];
  for (const t of candidatas) {
    const got = await db
      .update(schema.dayTasks)
      .set({ checkStatus: "conferindo", checkStartedAt: startedAt })
      .where(
        and(
          eq(schema.dayTasks.id, t.id),
          eq(schema.dayTasks.checkStatus, t.checkStatus),
          eq(schema.dayTasks.done, false),
        ),
      )
      .returning();
    if (got.length > 0) claimed.push(t);
  }
  if (claimed.length === 0) return 0;

  const lista = claimed
    .map((t) => `- id ${t.id} · ${t.date} · ${t.platform ? rotuloDaPlataforma(t.platform, config) : "sem plataforma"} · ${t.title}${t.checkNote ? ` (nota anterior: ${t.checkNote})` : ""}`)
    .join("\n");
  const result = await ctx.agent
    .spawnTask(
      [
        `Tarefas do Dashboard do Modo Proativo de ${config.nome}: confere e resolve AGORA, sem pedir nada no chat. Responde em português.`,
        ``,
        opcoes.todas
          ? `Limpeza da lista: a lista encheu de duplicada e de tarefa que o fato já resolveu. Confere cada uma abaixo e deixa pendente só o que ainda é real hoje.`
          : `Regra do dono: o que tu pode conferir, tu confere e fecha sozinho, sem esperar vencer nem ele pedir. Estas estão pendentes:`,
        lista,
        ``,
        `Pra cada uma, confere tu mesmo na fonte real (estado dos cartões deste painel, e-mail conectado, plataforma pela nuvem, memória/chats recentes) e resolve:`,
        `- Já estava feita, já foi enviada/agendada/resolvida, o cartão já foi decidido/descartado, ou é duplicada de outra tarefa que continua na lista: resultado "feita", nota curta com a prova e a data (ex.: "Conferido em DD/MM/AAAA: a proposta já tinha sido enviada em DD/MM."). Tarefa de decidir/enviar que já está no cartão não fica na lista de tarefas: fecha como feita dizendo que a decisão/envio está no cartão.`,
        `- Conferiu e só falta o dono decidir ou fazer algo que só ele faz (aprovar, descartar, responder cliente, escolher horário): resultado "precisa_decisao", nota dizendo em palavras simples o que tu conferiu e qual é a decisão exata dele. Não decide por ele, não aprova nada no lugar dele e não usa precisa_decisao pra conferência que tu mesmo pode fazer.`,
        `- Não deu pra conferir nem fazer pela nuvem (plataforma fora, sessão caída, sem acesso; nunca espera o computador dele): resultado "nao_consegui", nota com o motivo simples. O painel tenta de novo sozinho depois; não deixa como tarefa pra ele conferir.`,
        ``,
        `Regras duras: não envia proposta, DM, e-mail nem mensagem pra ninguém nesta conferência, salvo envio que ele já aprovou e agendou no painel (esse o painel dispara sozinho na hora; não mexe em agendamento nenhum). Não apaga cartão, proposta nem tarefa: fechar é marcar feita com a nota. Se a conferência mudar o estado de um cartão (proposta enviada, resposta chegou), atualiza o cartão pela ação própria dele. Não cria tarefa nova nesta conferência. Número sempre com data.`,
        `Cartão com o título "${TITULO_TESTE}" é só pra testar o botão Aprovar: não envia, não confere e não mexe nele.`,
        ``,
        `Entrega chamando a ação saveTaskChecks deste Space com checks: uma entrada por tarefa acima (id, resultado, nota). Nenhuma tarefa pode ficar sem entrada.`,
      ].join("\n"),
      {
        expectsAction: "saveTaskChecks",
        dedupeKey: `tarefas-conferir-${claimed.map((t) => t.id).join("-")}-${startedAt}`,
      },
    )
    .catch(() => ({ ok: false as const, error: "spawn falhou" }));
  if (!result.ok) {
    // Não conseguiu nem começar: volta pra fila com erro e horário,
    // pra próxima conferência tentar de novo sem ele precisar pedir.
    for (const t of claimed) {
      await db
        .update(schema.dayTasks)
        .set({
          checkStatus: "erro",
          checkNote:
            "Não consegui começar a conferência agora. Tento de novo sozinho, sem tu precisar pedir.",
          checkStartedAt: new Date().toISOString(),
        })
        .where(eq(schema.dayTasks.id, t.id));
    }
    ctx.invalidateQueries();
    return 0;
  }
  ctx.invalidateQueries();
  return claimed.length;
}

export const Actions = {
  getDashboard: defineAction({
    description:
      "Lê o dashboard do Modo Proativo: oportunidades do pipeline, atividade agregada por plataforma e tarefas, com o estado da última atualização.",
    request: z.object({ today: dateSchema }),
    response: z.object({
      opportunities: z.array(opportunitySchema),
      activity: z.array(activitySchema),
      tasks: z.array(taskSchema),
      status: refreshStatusSchema,
      // Última mexida real nos dados (oportunidade, atividade ou tarefa).
      // É o "Atualizado às HH:MM" do subtítulo quando a atualização em
      // segundo plano ainda nunca rodou (status.asOf nulo).
      lastUpdatedAt: z.string().nullable(),
      // Tema escolhido (claro/cinza), guardado no servidor para não voltar
      // para claro sozinho. null = ainda não escolheu neste painel.
      tema: z.enum(["claro", "cinza"]).nullable(),
      // Identidade de quem usa o painel (nome, @, fuso), configurável.
      config: configSchema,
      // Serviço do dono do painel no modelo de resposta ao cliente (etapa Respondeu).
      modeloResposta: modeloRespostaSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Abrir o painel destrava cartão preso (analisando/agendado sem
      // saída) mesmo se a conferência de 5 min não estiver rodando.
      await unstickCards(ctx).catch(() => undefined);
      // Abrir o painel também dispara a fila da nuvem vencida (envio
      // agendado que chegou a hora e tentativa que já pode repetir),
      // sem depender só da conferência de 5 min nem de máquina dele.
      await dispatchDueSends(ctx).catch(() => 0);
      // Ao abrir, a lista se limpa sozinha: duplicada e tarefa que o
      // fato já resolveu fecham na hora, e o que o agente pode
      // conferir ele confere sem esperar vencer nem pedir.
      await reconcileTasks(ctx, args.today).catch(() => 0);
      await dispatchCheckableTasks(ctx, args.today).catch(() => 0);
      const opps = await db
        .select()
        .from(schema.opportunities)
        .orderBy(desc(schema.opportunities.updatedAt));
      const activity = await db
        .select()
        .from(schema.activityLogs)
        .orderBy(desc(schema.activityLogs.date), asc(schema.activityLogs.platform))
        .limit(90);
      const allTasks = await db
        .select()
        .from(schema.dayTasks)
        .orderBy(asc(schema.dayTasks.date), asc(schema.dayTasks.id));
      // Tarefas de hoje em diante + pendentes atrasadas; feitas antigas saem.
      const tasks = allTasks.filter((t) => t.date >= args.today || !t.done);
      const lastMs = Math.max(
        0,
        ...opps.map((o) => o.updatedAt.getTime()),
        ...activity.map((a) => a.updatedAt.getTime()),
        ...allTasks.map((t) => t.createdAt.getTime()),
      );
      return {
        opportunities: opps.map((o) => toOpportunity(o)),
        activity: activity.map((a) => ({
          id: a.id,
          date: a.date,
          platform: a.platform,
          prospected: a.prospected,
          proposalsSent: a.proposalsSent,
          responses: a.responses,
          notes: a.notes,
        })),
        tasks: tasks.map((t) => ({
          id: t.id,
          title: t.title,
          date: t.date,
          platform: t.platform,
          done: t.done,
          check_status: t.checkStatus,
          check_note: t.checkNote,
        })),
        status: await refreshStatus(ctx, REFRESH_KEY),
        lastUpdatedAt: lastMs > 0 ? new Date(lastMs).toISOString() : null,
        tema: await readTema(ctx),
        config: await readConfig(ctx),
        modeloResposta: await readModeloResposta(ctx),
      };
    },
  }),

  setTema: defineAction({
    description:
      "Guarda o tema escolhido no dashboard do Modo Proativo (claro ou cinza) no servidor, para ele não voltar para claro sozinho ao recarregar ou trocar de aparelho.",
    request: z.object({ tema: z.enum(["claro", "cinza"]) }),
    response: z.object({ ok: z.literal(true), tema: z.enum(["claro", "cinza"]) }),
    async handler(ctx, args): Promise<{ ok: true; tema: "claro" | "cinza" }> {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.preferences)
        .values({ key: "tema", value: args.tema, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.preferences.key,
          set: { value: args.tema, updatedAt: new Date() },
        });
      ctx.invalidateQueries();
      return { ok: true, tema: args.tema };
    },
  }),

  setConfig: defineAction({
    description:
      "Guarda a configuração de quem usa o painel: nome que aparece na lateral, os dois @ do Instagram e o fuso dos horários de envio. É o que faz o painel nascer com a identidade de quem usa, não de outra empresa.",
    request: configSchema,
    response: z.object({ ok: z.literal(true), config: configSchema }),
    async handler(ctx, args): Promise<{ ok: true; config: PanelConfig }> {
      if (!fusoValido(args.fuso)) {
        throw new Error("Esse fuso não existe. Escolhe um da lista, ex.: America/Sao_Paulo.");
      }
      const config: PanelConfig = {
        nome: args.nome,
        instagramEmpresa: args.instagramEmpresa.startsWith("@") || !args.instagramEmpresa
          ? args.instagramEmpresa
          : `@${args.instagramEmpresa}`,
        instagramPessoal: args.instagramPessoal.startsWith("@") || !args.instagramPessoal
          ? args.instagramPessoal
          : `@${args.instagramPessoal}`,
        fuso: args.fuso,
      };
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.preferences)
        .values({ key: "config", value: JSON.stringify(config), updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.preferences.key,
          set: { value: JSON.stringify(config), updatedAt: new Date() },
        });
      ctx.invalidateQueries();
      return { ok: true, config };
    },
  }),

  setModeloResposta: defineAction({
    description:
      "Guarda o serviço do dono do painel para o modelo de resposta ao cliente: o serviço, o que entrega, a forma de pagamento e o próximo passo. Só serve para montar o texto que a pessoa copia; nada é enviado a ninguém.",
    request: modeloRespostaSchema,
    response: z.object({ ok: z.literal(true), modeloResposta: modeloRespostaSchema }),
    async handler(ctx, args): Promise<{ ok: true; modeloResposta: ModeloResposta }> {
      const valor = JSON.stringify(args);
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.preferences)
        .values({ key: "modelo_resposta", value: valor, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.preferences.key,
          set: { value: valor, updatedAt: new Date() },
        });
      ctx.invalidateQueries();
      return { ok: true, modeloResposta: args };
    },
  }),

  addOpportunity: defineAction({
    description:
      "Adiciona uma oportunidade ao pipeline do Modo Proativo. Cartão novo de freela só entra com nota (score) e motivo da nota (nota_motivo); nota 7+ aguardando decisão já entra com o rascunho da proposta escrito (gravar rascunho não envia nada).",
    request: z.object(opportunityInput),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      recusarTituloDeTeste(args.title);
      validarEntradaLista(args);
      const rascunho = args.rascunho?.trim() ?? "";
      if (rascunho && args.stage === "aguardando_decisao" && args.score >= 7) {
        validarRascunhoNaoRepete(args.title, rascunho, await rascunhosDaLista(ctx));
      }
      const db = ctx.db<typeof schema>();
      const { analise: _analise, nota_motivo, rascunho: _rascunho, liberacao_em, ...fields } = args;
      const [row] = await db
        .insert(schema.opportunities)
        .values({
          ...fields,
          ...resolveAnalise(args),
          sourceUrl: args.sourceUrl || null,
          verdict: args.verdict ?? "",
          checkLabel: args.checkLabel ?? "",
          checkUrl: args.checkUrl || null,
          notaMotivo: nota_motivo,
          liberacaoEm: liberacao_em ?? null,
          rascunho,
          rascunhoEm: rascunho ? new Date().toISOString() : null,
          // Espelho antigo do mesmo texto, pra aprovação usar o rascunho.
          proposalText: rascunho,
        })
        .returning();
      if (!row) throw new Error("Não consegui salvar a oportunidade.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateOpportunity: defineAction({
    description:
      "Edita uma oportunidade do pipeline (título, plataforma, etapa, valores, nota e motivo da nota, próximo passo, prazo). Aceita rascunho: grava o texto e rascunho_em sem enviar, sem aprovar e sem agendar nada; rascunho vazio não apaga o texto que já está no cartão.",
    request: z.object({ id: z.number().int().positive(), ...opportunityUpdateInput }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [atual] = await db
        .select()
        .from(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id));
      if (!atual) throw new Error("Oportunidade não encontrada.");
      // Cartão de verdade não vira teste por renomeação (e não para de enviar).
      if (!ehCartaoTeste(atual)) recusarTituloDeTeste(args.title);
      const rascunhoNovo = args.rascunho?.trim() ?? "";
      const rascunhoMudou = rascunhoNovo !== "" && rascunhoNovo !== rascunhoOf(atual);
      if (
        rascunhoMudou &&
        args.stage === "aguardando_decisao" &&
        args.score !== null &&
        args.score >= 7
      ) {
        validarRascunhoNaoRepete(args.title, rascunhoNovo, await rascunhosDaLista(ctx, args.id));
      }
      const { id, analise: _analise, nota_motivo, rascunho: _rascunho, liberacao_em, ...fields } = args;
      await db
        .update(schema.opportunities)
        .set({
          ...fields,
          // Etapa editada na mão não pode brigar com o status do envio:
          // enviada vira enviado, descartado cancela o agendamento.
          ...(fields.stage !== atual.stage
            ? envioCoerenteComEtapa(fields.stage, atual)
            : {}),
          ...resolveAnalise(args),
          // Cartão de teste não perde a marca: o título dele não muda.
          ...(ehCartaoTeste(atual) ? { title: atual.title } : {}),
          sourceUrl: fields.sourceUrl || null,
          verdict: fields.verdict ?? "",
          checkLabel: fields.checkLabel ?? "",
          checkUrl: fields.checkUrl || null,
          notaMotivo: nota_motivo !== undefined ? nota_motivo : atual.notaMotivo,
          liberacaoEm: liberacao_em !== undefined ? liberacao_em : atual.liberacaoEm,
          // Rascunho vazio na edição não apaga o texto guardado.
          ...(rascunhoNovo
            ? {
                rascunho: rascunhoNovo,
                rascunhoEm: rascunhoMudou
                  ? new Date().toISOString()
                  : atual.rascunhoEm,
                proposalText: rascunhoNovo,
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveRascunho: defineAction({
    description:
      "Grava ou edita só o rascunho da proposta no cartão (rascunho + rascunho_em). Não envia, não aprova, não muda etapa e não mexe em sendStatus nem scheduledFor. Rascunho de nota 7+ aguardando aprovação não pode passar de 70% de semelhança com os outros aguardando.",
    request: z.object({
      id: z.number().int().positive(),
      rascunho: z.string().trim().min(1, "Escreve o texto do rascunho.").max(6000),
    }),
    response: z.object({
      ok: z.literal(true),
      rascunho: z.string(),
      rascunho_em: z.string(),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{ ok: true; rascunho: string; rascunho_em: string }> {
      const db = ctx.db<typeof schema>();
      const [opp] = await db
        .select()
        .from(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id));
      if (!opp) throw new Error("Oportunidade não encontrada.");
      if (
        opp.stage === "aguardando_decisao" &&
        opp.score !== null &&
        opp.score >= 7 &&
        !INSTAGRAM_PLATFORMS.includes(opp.platform)
      ) {
        validarRascunhoNaoRepete(opp.title, args.rascunho, await rascunhosDaLista(ctx, opp.id));
      }
      const rascunhoEm = new Date().toISOString();
      await db
        .update(schema.opportunities)
        .set({
          rascunho: args.rascunho,
          rascunhoEm,
          // Mesmo texto no campo antigo, pra aprovação usar este rascunho.
          proposalText: args.rascunho,
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, rascunho: args.rascunho, rascunho_em: rascunhoEm };
    },
  }),

  setStage: defineAction({
    description: "Move uma oportunidade de etapa (ex.: aprovar, marcar enviada, respondeu, fechado, descartado).",
    request: z.object({ id: z.number().int().positive(), stage: stageSchema }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [atual] = await db
        .select()
        .from(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id));
      if (!atual) throw new Error("Oportunidade não encontrada.");
      await db
        .update(schema.opportunities)
        .set({
          stage: args.stage,
          ...envioCoerenteComEtapa(args.stage, atual),
          // Decidiu (aprovou, descartou, avançou): sai do destaque.
          ...(args.stage !== "aguardando_decisao"
            ? { conferenciaPedidaEm: null }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  clearDecisionPin: defineAction({
    description:
      "Botão 'Tirar do destaque' do cartão conferido: tira o cartão do destaque sem descartar nem aprovar. Ele continua na lista única esperando aprovação, na ordem da nota dele, com a conferência gravada.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.opportunities)
        .set({ conferenciaPedidaEm: null, updatedAt: new Date() })
        .where(eq(schema.opportunities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  requestAnalysis: defineAction({
    description:
      "Botões 'Analisar pra mim' e 'Confere pra mim' do painel: o agente analisa a oportunidade (orçamento, escopo, recorrência, prova, concorrência, risco), confere o que estiver pendente no cartão, dá nota e devolve a resposta no próprio cartão, sem precisar conversar no chat.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [opp] = await db
        .select()
        .from(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id));
      if (!opp) throw new Error("Oportunidade não encontrada.");
      if (ehCartaoTeste(opp)) {
        throw new Error("Cartão de teste não pede análise: ele não é de um cliente de verdade.");
      }
      if (opp.stage !== "aguardando_decisao" && opp.stage !== "proposta_preparada") {
        throw new Error(
          "Esse cartão já saiu da decisão (enviada, respondida, fechada ou descartada), então não tem análise nova pra pedir.",
        );
      }
      if (opp.analysisStatus === "analisando" && Date.now() - opp.updatedAt.getTime() < 45 * 60 * 1000) {
        throw new Error("Já estou conferindo esse cartão. A resposta volta nele.");
      }
      const outrosRascunhos = (await rascunhosDaLista(ctx, opp.id)).filter((o) =>
        o.rascunho.trim(),
      );
      await db
        .update(schema.opportunities)
        .set({
          analysisStatus: "analisando",
          // Destaque até decidir: a resposta volta neste cartão na Lista
          // do dia, mesmo se a nota ficar abaixo de 7.
          conferenciaPedidaEm: new Date().toISOString(),
          workflowNote:
            "Conferindo. A resposta volta neste cartão, em destaque na lista até você decidir.",
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, args.id));
      const result = await ctx.agent
        .spawnTask(
        [
          `Analisa esta oportunidade do Dashboard do Modo Proativo e devolve a resposta no painel. Responde em português.`,
          ``,
          `Oportunidade id ${opp.id}: "${opp.title}" (${opp.platform}, etapa ${opp.stage}).`,
          opp.sourceUrl ? `Link: ${opp.sourceUrl}` : `Sem link guardado: procura o projeto pelo título no e-mail (pessoal e da empresa) e na plataforma.`,
          opp.checkLabel ? `O que falta conferir neste cartão: ${opp.checkLabel}` : ``,
          opp.checkUrl ? `Rota direta pra conferir: ${opp.checkUrl}` : ``,
          opp.checkLabel || opp.verdict === "conferir_antes"
            ? `O dono do painel clicou em "Confere pra mim": confere tu mesmo o que falta, pela nuvem, e devolve o veredito já resolvido (propor ou nao_propor). Só mantém conferir_antes se for decisão que só ele pode tomar, dizendo exatamente qual é.`
            : ``,
          analiseOf(opp).conclusao ? `O que já se sabe: ${analiseOf(opp).conclusao}` : ``,
          analiseOf(opp).bom ? `Pontos a favor já anotados:\n${analiseOf(opp).bom}` : ``,
          analiseOf(opp).ruim ? `Pontos contra já anotados:\n${analiseOf(opp).ruim}` : ``,
          opp.nextAction ? `Próximo passo atual: ${opp.nextAction}` : ``,
          ``,
          `Analisa com evidência (abre o projeto/e-mail e confere: quanto o cliente quer pagar, o que ele quer feito, quantas pessoas já mandaram proposta, se o cliente ainda entra na plataforma e se você já fez algo parecido; anota data e hora da leitura). Se o link abrir outro projeto ou não abrir, isso é a notícia principal: diz em palavras simples qual projeto abriu e que não deu pra confirmar este. Dá nota de 0 a 10 (chance de valer a pena) SEMPRE, com nota_motivo em uma ou duas frases simples dizendo por que essa nota, e sugere quanto cobrar (valueMin/valueMax em reais); manutenção mensal e prazo entram escritos de forma simples num ponto a favor ou contra, conforme pesem, sem esticar o resumo.`,
          `Lista única: todas as aguardando decisão ficam numa lista só, qualquer nota, ordenada da maior pra menor com a nota ao lado do cartão; não existe mais separar lista do dia de fora da lista. Este cartão foi pedido pelo dono do painel, então fica em destaque até ele decidir, mesmo com nota abaixo de 7; a nota e o motivo vão gravados do mesmo jeito, sem inflar a nota pra segurar o cartão.`,
          `Liberação real do envio: confere na plataforma se o projeto ainda está em exclusividade ou se a cota do plano trava o envio, e grava liberacao_em com o dia e a hora exatos em que libera ('AAAA-MM-DDTHH:MM', no fuso configurado no painel). Se já estiver liberado pra enviar, grava liberacao_em null. Se a plataforma não mostrar a hora exata, não inventa horário (nada de 'amanhã às 09:00'): deixa liberacao_em de fora e diz isso na análise em palavras simples.`,
          `Se a nota for 7 ou mais, escreve também o rascunho da proposta (campo rascunho): texto pronto pra aprovar, citando algo específico que este lead pediu (um detalhe do pedido dele, não frase genérica) e sem repetir os outros rascunhos aguardando aprovação, nenhum acima de 70% de semelhança. Gravar o rascunho NÃO é enviar: não envia, não aprova e não agenda nada nesta análise.`,
          outrosRascunhos.length
            ? `Rascunhos que já estão aguardando aprovação, pra não repetir (compara o teu com cada um antes de entregar):\n${outrosRascunhos.map((o) => `- "${o.title}": ${o.rascunho.slice(0, 600)}`).join("\n")}`
            : `Ainda não há outro rascunho aguardando aprovação pra comparar.`,
          rascunhoOf(opp)
            ? `Este cartão já tem rascunho gravado. Se a nota continuar 7 ou mais, mantém ou melhora esse texto citando o pedido; não apaga.`
            : ``,
          ``,
          LINGUAGEM_SIMPLES,
          ``,
          `NÃO envia proposta nem mensagem pra ninguém nesta análise. Não guarda nome de lead.`,
          `Entrega chamando saveAnalysis com id ${opp.id}, verdict, score (obrigatório, 0 a 10), nota_motivo (obrigatório, por que essa nota), rascunho (obrigatório se a nota for 7 ou mais: proposta escrita citando algo específico do pedido, sem repetir os outros aguardando aprovação), analise com os três campos do contrato do painel (analise.conclusao (resumo de no máximo 2 frases curtas e simples), analise.bom e analise.ruim (os dois lados sempre, um motivo por linha, ou a frase 'Nada a favor/contra que eu tenha visto.' quando o lado estiver vazio de verdade)), nextAction (uma frase), valueMin e valueMax quando der pra sugerir preço, e checkLabel + checkUrl sempre que faltar conferir alguma coisa, e liberacao_em com a liberação real conferida (ou null se já liberou). Grava sempre analise.bom, analise.ruim e analise.conclusao: análise só como goodPoints/badPoints/explanation aparece incompleta no painel.`,
        ]
          .filter(Boolean)
          .join("\n"),
          { expectsAction: "saveAnalysis", dedupeKey: `analise-${opp.id}-${opp.updatedAt.getTime()}` },
        )
        .catch(() => ({ ok: false as const, error: "spawn falhou" }));
      if (!result.ok) {
        await db
          .update(schema.opportunities)
          .set({ analysisStatus: "erro", workflowNote: "Não consegui iniciar a análise. Tenta de novo pelo painel.", updatedAt: new Date() })
          .where(eq(schema.opportunities.id, args.id));
        throw new Error("Não consegui iniciar a análise agora. Tenta de novo.");
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveAnalysis: defineAction({
    description:
      "Grava a análise devolvida pelo agente no cartão nos nomes do contrato do painel (analise.bom, analise.ruim e analise.conclusao), com nota (score) e motivo da nota (nota_motivo) obrigatórios; nota 7+ aguardando decisão exige o rascunho da proposta escrito, citando algo do lead e sem passar de 70% de semelhança com os outros aguardando aprovação. Gravar análise e rascunho não envia nem aprova nada.",
    request: z.object({
      id: z.number().int().positive(),
      score: z.number().int().min(0).max(10),
      nota_motivo: z
        .string()
        .trim()
        .min(1, "Escreve o motivo da nota em palavras simples.")
        .max(600),
      rascunho: z.string().trim().max(6000).optional(),
      // Contrato do painel: analise.bom, analise.ruim, analise.conclusao.
      analise: analiseSchema.optional(),
      // Espelho antigo, aceito por compatibilidade; o contrato manda.
      explanation: z.string().trim().max(1200).optional(),
      nextAction: z.string().trim().max(300),
      valueMin: z.number().int().min(0).nullable().optional(),
      valueMax: z.number().int().min(0).nullable().optional(),
      verdict: z.enum(["propor", "conferir_antes", "nao_propor"]).optional(),
      goodPoints: z.string().trim().max(900).optional(),
      badPoints: z.string().trim().max(900).optional(),
      checkLabel: z.string().trim().max(160).optional(),
      checkUrl: z.string().trim().max(500).nullable().optional(),
      // Liberação real conferida na plataforma; null = já liberou.
      liberacao_em: dateTimeSchema.nullable().optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [opp] = await db
        .select()
        .from(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id));
      if (!opp) throw new Error("Oportunidade não encontrada.");
      const atual = analiseOf(opp);
      const gravada = resolveAnalise({
        analise: args.analise,
        goodPoints: args.goodPoints ?? atual.bom,
        badPoints: args.badPoints ?? atual.ruim,
        explanation: args.explanation ?? atual.conclusao,
      });
      if (!gravada.analiseConclusao) {
        throw new Error("Manda a conclusão da análise em analise.conclusao.");
      }
      const rascunhoNovo = args.rascunho?.trim() ?? "";
      const rascunhoFinal = rascunhoNovo || rascunhoOf(opp);
      if (
        opp.stage === "aguardando_decisao" &&
        args.score >= 7 &&
        !INSTAGRAM_PLATFORMS.includes(opp.platform) &&
        !rascunhoFinal
      ) {
        throw new Error(
          `Nota ${args.score}: manda também o rascunho da proposta escrito, citando algo específico do pedido. Gravar o rascunho não envia nada.`,
        );
      }
      if (
        rascunhoNovo &&
        rascunhoNovo !== rascunhoOf(opp) &&
        opp.stage === "aguardando_decisao" &&
        args.score >= 7 &&
        !INSTAGRAM_PLATFORMS.includes(opp.platform)
      ) {
        validarRascunhoNaoRepete(opp.title, rascunhoNovo, await rascunhosDaLista(ctx, opp.id));
      }
      await db
        .update(schema.opportunities)
        .set({
          analysisStatus: "pronta",
          verdict: args.verdict ?? opp.verdict,
          ...gravada,
          // Veredito resolvido apaga a pendência antiga: sem isso o
          // "Confere pra mim" continuava aparecendo depois de conferido.
          checkLabel:
            args.verdict && args.verdict !== "conferir_antes"
              ? (args.checkLabel ?? "")
              : (args.checkLabel ?? opp.checkLabel),
          checkUrl:
            args.verdict && args.verdict !== "conferir_antes" && args.checkUrl === undefined
              ? null
              : args.checkUrl !== undefined
                ? args.checkUrl
                : opp.checkUrl,
          liberacaoEm:
            args.liberacao_em !== undefined ? args.liberacao_em : opp.liberacaoEm,
          score: args.score,
          notaMotivo: args.nota_motivo,
          ...(rascunhoNovo
            ? {
                rascunho: rascunhoNovo,
                rascunhoEm:
                  rascunhoNovo !== rascunhoOf(opp)
                    ? new Date().toISOString()
                    : opp.rascunhoEm,
                proposalText: rascunhoNovo,
              }
            : {}),
          nextAction: args.nextAction || opp.nextAction,
          valueMin: args.valueMin !== undefined ? args.valueMin : opp.valueMin,
          valueMax: args.valueMax !== undefined ? args.valueMax : opp.valueMax,
          workflowNote:
            opp.conferenciaPedidaEm && args.score < 7
              ? `Conferi: nota ${args.score} de 10. O cartão fica em destaque na lista até você decidir.`
              : args.verdict === "conferir_antes"
              ? "Não aprova ainda: falta conferir uma coisa. No cartão, Conferir projeto abre pra ti e Confere pra mim eu confiro."
              : args.verdict === "nao_propor"
                ? "Minha recomendação é não propor. Se quiser mesmo assim, aprova aqui embaixo."
                : args.score >= 7 && rascunhoFinal
                  ? "Vale a pena e o rascunho já está escrito no cartão. Se aprovar, envio esse texto agora se já liberou; se ainda não, agendo pra liberação e envio sozinho."
                  : "Vale a pena. Se aprovar, preparo a proposta e envio agora se já liberou; se ainda não, agendo pra liberação e envio sozinho.",
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  approveAndPrepare: defineAction({
    description:
      "Botão 'Aprovar' do painel, um clique só: se já liberou, envia na hora pela nuvem; se a liberação real gravada no cartão ainda não chegou, agenda pra liberação e envia sozinho nessa hora; se a liberação ainda não foi conferida, a tarefa confere na plataforma e envia ou agenda pra liberação. Aprovada que ainda não saiu fica na aba Pendentes com o porquê. 'Agendar pra outro horário' é opcional e horário antes da liberação é corrigido pra liberação. O resultado volta pro cartão.",
    request: z.object({
      id: z.number().int().positive(),
      mode: z.enum(["agora", "agendar"]),
      // "AAAA-MM-DDTHH:MM" no fuso configurado no painel.
      scheduledFor: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Escolhe data e hora do envio.")
        .nullable(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [opp] = await db
        .select()
        .from(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id));
      if (!opp) throw new Error("Oportunidade não encontrada.");
      if (args.mode === "agendar" && !args.scheduledFor) {
        throw new Error("Escolhe data e hora pra agendar o envio.");
      }
      if (opp.stage !== "aguardando_decisao" && opp.stage !== "proposta_preparada") {
        throw new Error(
          opp.stage === "descartado"
            ? "Esse cartão foi descartado, então não aprova nem envia. Se mudou de ideia, volta a etapa dele pra Aguardando decisão na edição."
            : "Essa proposta já saiu da decisão (enviada, respondida, reunião, fechada ou sem resposta), então não aprova de novo. Nada foi enviado outra vez.",
        );
      }
      if (opp.sendStatus === "enviado") {
        throw new Error("Essa proposta já foi enviada.");
      }
      if (
        opp.sendStatus === "preparando" &&
        Date.now() - opp.updatedAt.getTime() < 20 * 60 * 1000
      ) {
        throw new Error("Já estou preparando essa proposta. Espera um pouco e olha de novo.");
      }
      if (
        opp.sendStatus === "enviando" &&
        Date.now() - opp.updatedAt.getTime() < 20 * 60 * 1000
      ) {
        throw new Error("Já estou enviando essa proposta. Espera um pouco e olha de novo.");
      }
      // Liberação real manda no horário: o padrão antigo
      // "amanhã às 09:00" não era liberação nenhuma. Com liberação futura
      // gravada, "enviar agora" vira agendamento pra liberação e agendar
      // pra antes dela é corrigido pra liberação. Horário escolhido
      // depois da liberação continua valendo (espalhar cota é escolha).
      const { fuso } = await readConfig(ctx);
      const liberacaoMs = scheduledMs(opp.liberacaoEm, fuso);
      const liberacaoFutura =
        opp.liberacaoEm && liberacaoMs !== null && liberacaoMs > Date.now()
          ? opp.liberacaoEm
          : null;
      let mode = args.mode;
      let scheduledFor = args.mode === "agendar" ? args.scheduledFor : null;
      let corrigidoPraLiberacao = false;
      if (liberacaoFutura) {
        const escolhidoMs = scheduledMs(scheduledFor, fuso);
        if (mode === "agora" || escolhidoMs === null || escolhidoMs < (liberacaoMs ?? 0)) {
          mode = "agendar";
          scheduledFor = liberacaoFutura;
          corrigidoPraLiberacao = true;
        }
      }

      // Cartão de teste: faz o mesmo caminho no cartão, sem agente e sem
      // envio. "Agora" vira enviado de
      // mentira na hora; "agendar" fica agendado e, na hora marcada, a
      // conferência de 5 min marca como enviado de mentira.
      if (ehCartaoTeste(opp)) {
        if (!rascunhoOf(opp).trim()) {
          throw new Error("O cartão de teste precisa de um texto antes de aprovar. Escreve qualquer texto no rascunho.");
        }
        await db
          .update(schema.opportunities)
          .set(
            mode === "agendar" && scheduledFor
              ? {
                  stage: "proposta_preparada",
                  sendStatus: "agendado",
                  scheduledFor,
                  sendAttempts: 0,
                  nextRetryAt: null,
                  conferenciaPedidaEm: null,
                  workflowNote: `Teste: agendado para ${fmtScheduled(scheduledFor)}. Nada vai sair; nessa hora o cartão só marca como enviado de teste.`,
                  updatedAt: new Date(),
                }
              : {
                  stage: "proposta_enviada",
                  sendStatus: "enviado",
                  scheduledFor: null,
                  sendAttempts: 0,
                  nextRetryAt: null,
                  conferenciaPedidaEm: null,
                  workflowNote: notaTesteEnviado(fmtScheduled(agoraNoFuso(fuso))),
                  updatedAt: new Date(),
                },
          )
          .where(eq(schema.opportunities.id, args.id));
        ctx.invalidateQueries();
        return { ok: true };
      }

      // Agendar com o texto já pronto é só guardar o horário no cartão:
      // o painel confere de 5 em 5 minutos e dispara o envio na hora
      // combinada (dispatchDueSends). Nenhum agente, nenhum agendamento
      // externo; era essa dependência que falhava e deixava a proposta
      // pronta sem envio marcado.
      if (mode === "agendar" && scheduledFor && rascunhoOf(opp).trim()) {
        await db
          .update(schema.opportunities)
          .set({
            stage: "proposta_preparada",
            sendStatus: "agendado",
            scheduledFor,
            sendAttempts: 0,
            nextRetryAt: null,
            conferenciaPedidaEm: null,
            workflowNote: corrigidoPraLiberacao
              ? `Ainda não foi enviada: aprovada, mas só libera em ${fmtScheduled(scheduledFor)}. Deixei agendada pra liberação e envio pela nuvem nessa hora.`
              : notaAgendado(scheduledFor),
            updatedAt: new Date(),
          })
          .where(eq(schema.opportunities.id, args.id));
        ctx.invalidateQueries();
        return { ok: true };
      }

      await db
        .update(schema.opportunities)
        .set({
          stage: "proposta_preparada",
          sendStatus: mode === "agora" ? "enviando" : "preparando",
          scheduledFor,
          // Clique novo zera a fila: é aprovação/tentativa nova dele.
          sendAttempts: mode === "agora" ? 1 : 0,
          nextRetryAt: null,
          conferenciaPedidaEm: null,
          workflowNote:
            mode === "agora"
              ? "Ainda não foi enviada: aprovada no painel, enviando pela nuvem agora."
              : corrigidoPraLiberacao
                ? `Ainda não foi enviada: aprovada, mas só libera em ${scheduledFor ? fmtScheduled(scheduledFor) : "breve"}. Preparando o texto e deixo agendada pra liberação.`
                : `Ainda não foi enviada: aprovada no painel, preparando o texto. O envio fica agendado para ${scheduledFor ? fmtScheduled(scheduledFor) : "o horário escolhido"}.`,
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, args.id));

      const message =
        mode === "agora"
          ? sendTaskMessage(
              opp,
              `O dono do painel aprovou esta oportunidade pelo Dashboard do Modo Proativo e clicou em enviar agora. ENVIA AGORA, nesta mesma tarefa, PELA NUVEM (navegador da nuvem, login salvo), sem depender do computador dele e sem pedir nada no chat. Responde em português.`,
            )
          : [
              `O dono do painel aprovou esta oportunidade pelo Dashboard do Modo Proativo e agendou o envio para ${scheduledFor ? fmtScheduled(scheduledFor) : ""} (fuso ${fuso}). Prepara o texto da proposta e devolve no cartão, sem pedir nada no chat. Responde em português.`,
              ``,
              `Oportunidade id ${opp.id}: "${opp.title}" (${opp.platform}).`,
              opp.sourceUrl
                ? `Link: ${opp.sourceUrl}`
                : `Sem link guardado: encontra o projeto pelo título no e-mail (pessoal e da empresa) e na plataforma antes de preparar.`,
              opp.valueMin != null
                ? `Faixa aprovada: R$ ${opp.valueMin}${opp.valueMax != null && opp.valueMax !== opp.valueMin ? ` a R$ ${opp.valueMax}` : ""}. Campo da proposta: o piso da faixa.`
                : `Sem faixa de valor definida ainda.`,
              opp.explanation ? `Análise/contexto: ${opp.explanation}` : ``,
              opp.goodPoints ? `O que está a favor (usa na proposta, sem inventar):\n${opp.goodPoints}` : ``,
              opp.badPoints ? `O que está contra (não promete o que não dá):\n${opp.badPoints}` : ``,
              opp.nextAction ? `Próximo passo: ${opp.nextAction}` : ``,
              rascunhoOf(opp).trim()
                ? `Rascunho já gravado no cartão, usa este texto:\n${rascunhoOf(opp)}`
                : ``,
              ``,
              `NÃO envia agora e NÃO cria agendamento nenhum: o painel já guardou o horário e dispara o envio sozinho na hora combinada. Tua parte é só preparar o texto final.`,
              ``,
              REGRAS_ENVIO,
              ``,
              `Entrega chamando saveProposalResult com id ${opp.id}, proposalText (texto final), sendStatus 'agendado', scheduledFor '${scheduledFor}'${opp.liberacaoEm ? ` e liberacao_em '${opp.liberacaoEm}'` : ""} (só usa 'erro' se faltar valor ou não der pra preparar, explicando em palavras simples) e workflowNote começando com 'Ainda não foi enviada: <motivo simples>.', no máximo 2 frases, sem jargão de bastidor.`,
            ]
              .filter(Boolean)
              .join("\n");
      const result = await ctx.agent
        .spawnTask(message, {
          expectsAction: "saveProposalResult",
          dedupeKey: `aprovar-${opp.id}-${Date.now()}`,
        })
        .catch(() => ({ ok: false as const, error: "spawn falhou" }));
      if (!result.ok) {
        // Clique dele nunca se perde: se nem começar deu, entra na fila
        // da nuvem e a conferência de 5 min tenta de novo sozinha.
        // Antes isso virava erro final e só andava se ele clicasse de
        // novo.
        await db
          .update(schema.opportunities)
          .set({
            sendStatus: "aguardando_nuvem",
            nextRetryAt: proximaTentativaEm(1),
            workflowNote: notaFilaNuvem(),
            updatedAt: new Date(),
          })
          .where(eq(schema.opportunities.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveProposalResult: defineAction({
    description:
      "Grava o resultado da preparação/envio da proposta no cartão (texto final, status do envio, agendamento e nota com data).",
    request: z.object({
      id: z.number().int().positive(),
      proposalText: z.string().trim().max(6000).optional(),
      sendStatus: z.enum(["preparando", "agendado", "enviando", "enviado", "aguardando_chrome", "aguardando_nuvem", "erro"]),
      scheduledFor: z.string().trim().max(40).nullable().optional(),
      // Liberação real conferida na plataforma; null = já liberou.
      liberacao_em: dateTimeSchema.nullable().optional(),
      workflowNote: z.string().trim().max(600),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [opp] = await db
        .select()
        .from(schema.opportunities)
        .where(eq(schema.opportunities.id, args.id));
      if (!opp) throw new Error("Oportunidade não encontrada.");
      if (opp.stage === "descartado" || opp.stage === "fechado") {
        throw new Error("Esse cartão foi descartado/fechado e não recebe resultado de envio.");
      }
      if (
        (opp.sendStatus === "enviado" || ETAPAS_ENVIADAS.includes(opp.stage)) &&
        args.sendStatus !== "enviado"
      ) {
        throw new Error("Essa proposta já foi enviada; o resultado não volta pra não enviada.");
      }
      const proposalText =
        args.proposalText !== undefined && args.proposalText.trim()
          ? args.proposalText
          : rascunhoOf(opp);
      const scheduledFor =
        args.scheduledFor !== undefined ? args.scheduledFor : opp.scheduledFor;
      // Legado aguardando_chrome vira fila da nuvem na entrada.
      let sendStatus =
        args.sendStatus === "aguardando_chrome" ? "aguardando_nuvem" : args.sendStatus;
      let workflowNote = limparNotaEnvio(args.workflowNote);
      if (sendStatus === "erro" && notaDependeDeChrome(args.workflowNote)) {
        sendStatus = "aguardando_nuvem";
      }
      const { fuso } = await readConfig(ctx);
      const at = scheduledMs(scheduledFor, fuso);
      // Trava do furo: texto pronto + horário futuro
      // combinados = envio agendado no painel, mesmo que a tarefa
      // devolva 'erro'/'aguardando_chrome' por não ter conseguido criar
      // um agendamento externo. O painel dispara na hora; nada fica
      // pronto e perdido esperando conserto pelo chat.
      if (
        (sendStatus === "erro" || sendStatus === "aguardando_nuvem") &&
        proposalText.trim() &&
        scheduledFor &&
        at !== null &&
        at > Date.now()
      ) {
        sendStatus = "agendado";
        workflowNote = notaAgendado(scheduledFor);
      }
      // Fila da nuvem: agenda a próxima tentativa automática com espera
      // crescente; passou do teto, erro com o passo exato.
      let nextRetryAt: string | null = null;
      if (sendStatus === "aguardando_nuvem") {
        if (opp.sendAttempts >= MAX_TENTATIVAS_NUVEM) {
          sendStatus = "erro";
          workflowNote =
            "Ainda não foi enviada: tentei várias vezes pela nuvem e a plataforma não deixou. Confere o login da conta na nuvem e clica em Enviar agora no cartão.";
        } else {
          nextRetryAt = proximaTentativaEm(Math.max(opp.sendAttempts, 1));
          if (!/fila da nuvem|tento de novo/i.test(workflowNote)) {
            workflowNote = notaFilaNuvem();
          }
        }
      }
      if (sendStatus === "agendado" && at === null) {
        sendStatus = "erro";
        workflowNote =
          "Ainda não foi enviada: faltou o dia e a hora do envio. Agenda de novo no cartão.";
      }
      await db
        .update(schema.opportunities)
        .set({
          proposalText,
          // Mesmo texto no contrato do rascunho; rascunho_em só muda
          // quando o texto muda de verdade.
          rascunho: proposalText,
          rascunhoEm:
            proposalText && proposalText !== rascunhoOf(opp)
              ? new Date().toISOString()
              : opp.rascunhoEm,
          sendStatus,
          scheduledFor,
          nextRetryAt,
          liberacaoEm:
            args.liberacao_em !== undefined ? args.liberacao_em : opp.liberacaoEm,
          conferenciaPedidaEm:
            sendStatus === "enviado" || opp.stage !== "aguardando_decisao"
              ? null
              : opp.conferenciaPedidaEm,
          stage:
            sendStatus === "enviado"
              ? "proposta_enviada"
              : opp.stage === "aguardando_decisao"
                ? "proposta_preparada"
                : opp.stage,
          workflowNote,
          updatedAt: new Date(),
        })
        .where(eq(schema.opportunities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  processScheduledSends: defineAction({
    description:
      "Conferência de 5 em 5 minutos do painel: dispara pela nuvem o envio das propostas aprovadas cuja hora combinada chegou e as tentativas da fila da nuvem que já podem repetir, destrava envio pendurado, fecha sozinha tarefa duplicada ou já resolvida pelo fato e manda o agente conferir o que ele pode conferir. É o que faz aprovar e agendar funcionar sem depender do chat.",
    request: z.object({}),
    response: z.object({ dispatched: z.number() }),
    async handler(ctx) {
      const dispatched = await dispatchDueSends(ctx);
      const config = await readConfig(ctx);
      const hoje = hojeNoFuso(config.fuso);
      await reconcileTasks(ctx, hoje).catch(() => 0);
      const conferindo = await dispatchCheckableTasks(ctx, hoje).catch(() => 0);
      return { dispatched: dispatched + conferindo };
    },
  }),

  deleteOpportunity: defineAction({
    description: "Remove uma oportunidade do pipeline.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.opportunities).where(eq(schema.opportunities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  criarCartaoTeste: defineAction({
    description:
      "Cria um cartão de teste no painel para testar o botão Aprovar sem enviar nada: sem link, sem cliente, com um texto de exemplo. Aprovar nele nunca chama agente nem envia: o cartão anda de etapa como se tivesse saído, com uma nota dizendo que nada saiu. Pode apagar o cartão depois do teste.",
    request: z.object({}),
    response: z.object({ id: z.number() }),
    async handler(ctx): Promise<{ id: number }> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.opportunities)
        .values({
          title: TITULO_TESTE,
          platform: "Workana",
          stage: "aguardando_decisao",
          score: 8,
          notaMotivo: "Cartão de teste: serve só para testar o botão Aprovar.",
          sourceUrl: null,
          rascunho: RASCUNHO_TESTE,
          rascunhoEm: new Date().toISOString(),
          proposalText: RASCUNHO_TESTE,
          workflowNote: "Teste: aprovar este cartão não envia nada.",
        })
        .returning();
      if (!row) throw new Error("Não consegui criar o cartão de teste.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  logActivity: defineAction({
    description:
      "Registra (ou corrige) a atividade agregada de um dia numa plataforma: quantos prospectados, propostas enviadas e respostas. Sem nomes de leads.",
    request: z.object({
      date: dateSchema,
      platform: platformSchema,
      prospected: z.number().int().min(0).max(100000),
      proposalsSent: z.number().int().min(0).max(100000),
      responses: z.number().int().min(0).max(100000),
      notes: z.string().trim().max(300),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.activityLogs)
        .where(eq(schema.activityLogs.date, args.date));
      const match = existing.find((a) => a.platform === args.platform);
      if (match) {
        await db
          .update(schema.activityLogs)
          .set({ ...args, updatedAt: new Date() })
          .where(eq(schema.activityLogs.id, match.id));
      } else {
        await db.insert(schema.activityLogs).values(args);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteActivity: defineAction({
    description: "Remove um registro de atividade diária.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.activityLogs).where(eq(schema.activityLogs.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addTask: defineAction({
    description:
      "Adiciona uma tarefa ao trabalho do dia, sem duplicar: se já existe a mesma tarefa pendente (mesmo assunto, outra frase) ou feita no mesmo dia, devolve a que existe com duplicada true e não cria outra.",
    request: z.object({
      title: z.string().trim().min(1, "Escreve a tarefa.").max(200),
      date: dateSchema,
      platform: z.string().trim().max(60),
    }),
    response: z.object({ id: z.number(), duplicada: z.boolean() }),
    async handler(ctx, args) {
      const { id, criada } = await inserirTarefaSemDuplicar(ctx, args);
      ctx.invalidateQueries();
      return { id, duplicada: !criada };
    },
  }),

  toggleTask: defineAction({
    description: "Marca ou desmarca uma tarefa do dia como feita.",
    request: z.object({ id: z.number().int().positive(), done: z.boolean() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.dayTasks)
        .set(
          args.done
            ? { done: true, checkStatus: "", checkNote: "", checkStartedAt: null }
            : // Desmarcou: volta pra fila e, se estiver vencida, o
              // painel manda conferir sozinho na próxima abertura.
              { done: false, checkStatus: "", checkNote: "", checkStartedAt: null },
        )
        .where(eq(schema.dayTasks.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTask: defineAction({
    description: "Remove uma tarefa do dia.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.dayTasks).where(eq(schema.dayTasks.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveTaskChecks: defineAction({
    description:
      "Grava o resultado da conferência automática das tarefas: feita (já estava resolvida ou duplicada), precisa_decisao (conferida, só falta o dono decidir) ou nao_consegui (tenta de novo sozinho depois). É a entrega do agente que o painel dispara sozinho pra conferir o que ele pode conferir, sem esperar a tarefa vencer.",
    request: z.object({
      checks: z
        .array(
          z.object({
            id: z.number().int().positive(),
            resultado: z.enum(["feita", "precisa_decisao", "nao_consegui"]),
            nota: z.string().trim().min(1).max(400),
          }),
        )
        .min(1)
        .max(60),
    }),
    response: z.object({ ok: z.literal(true), gravadas: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; gravadas: number }> {
      const db = ctx.db<typeof schema>();
      const config = await readConfig(ctx);
      let gravadas = 0;
      for (const check of args.checks) {
        const patch =
          check.resultado === "feita"
            ? {
                done: true,
                // Volta pra hoje feita, com a nota da conferência:
                // ele vê que foi conferida e resolvida, em vez de a
                // tarefa sumir sem explicação.
                date: hojeNoFuso(config.fuso),
                checkStatus: "" as const,
                checkNote: check.nota,
                checkStartedAt: null,
              }
            : check.resultado === "precisa_decisao"
              ? {
                  done: false,
                  checkStatus: "precisa_decisao" as const,
                  checkNote: check.nota,
                  checkStartedAt: new Date().toISOString(),
                }
              : {
                  done: false,
                  checkStatus: "erro" as const,
                  checkNote: check.nota,
                  checkStartedAt: new Date().toISOString(),
                };
        const got = await db
          .update(schema.dayTasks)
          .set(patch)
          .where(eq(schema.dayTasks.id, check.id))
          .returning();
        if (got.length > 0) gravadas += 1;
      }
      // Conferência gravada pode ter resolvido o fato de outras
      // tarefas (duplicada da feita, envio que saiu): fecha junto.
      await reconcileTasks(ctx, hojeNoFuso(config.fuso)).catch(() => 0);
      ctx.invalidateQueries();
      return { ok: true, gravadas };
    },
  }),

  limparTarefas: defineAction({
    description:
      "Limpa a lista de tarefas deixando só o que ainda é real hoje: fecha na hora duplicada e tarefa já resolvida pelo fato no painel (proposta enviada/agendada, cartão descartado/decidido) e manda o agente conferir todas as pendentes restantes, fechando o que ele conferir via saveTaskChecks. Não apaga cartão, proposta, agendamento nem tarefa.",
    request: z.object({}),
    response: z.object({
      ok: z.literal(true),
      fechadas: z.number(),
      conferindo: z.number(),
      pendentes: z.number(),
    }),
    async handler(
      ctx,
    ): Promise<{ ok: true; fechadas: number; conferindo: number; pendentes: number }> {
      const db = ctx.db<typeof schema>();
      const config = await readConfig(ctx);
      const hoje = hojeNoFuso(config.fuso);
      const fechadas = await reconcileTasks(ctx, hoje);
      const conferindo = await dispatchCheckableTasks(ctx, hoje, {
        todas: true,
        limite: 60,
      }).catch(() => 0);
      const rows = await db.select().from(schema.dayTasks);
      const pendentes = rows.filter((t) => !t.done && t.date <= hoje).length;
      ctx.invalidateQueries();
      return { ok: true, fechadas, conferindo, pendentes };
    },
  }),

  seedInitial: defineAction({
    description:
      "Não semeia nada: painel novo nasce zerado. Antes esta ação enchia painel vazio com o pipeline de outra pessoa, o que vazaria dados pro cliente do produto. Mantida só pra compatibilidade; sempre devolve seeded false.",
    request: z.object({}),
    response: z.object({ seeded: z.literal(false) }),
    async handler(): Promise<{ seeded: false }> {
      return { seeded: false };
    },
  }),

  refreshDashboard: defineAction({
    description:
      "Atualiza o dashboard do Modo Proativo: o agente relê memória/chats recentes e os e-mails conectados (projetos novos de 99Freelas, Workana e LinkedIn) e grava só o que tiver evidência, sem enviar proposta nem mensagem pra ninguém.",
    request: z.object({}),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx) {
      // Envio agendado que chegou na hora sai antes da atualização:
      // aprovar e agendar no painel tem que funcionar sozinho, sem
      // depender de conversa nem de agendamento externo.
      await dispatchDueSends(ctx).catch(() => 0);
      const config = await readConfig(ctx);
      // Atualizar o painel também limpa a lista e confere tarefa sozinho.
      await reconcileTasks(ctx, hojeNoFuso(config.fuso)).catch(() => 0);
      await dispatchCheckableTasks(ctx, hojeNoFuso(config.fuso)).catch(() => 0);
      let status;
      try {
        status = await startBackgroundRefresh(ctx, REFRESH_KEY, {
        label: "dashboard do Modo Proativo",
        expectsAction: "saveRefresh",
        timeoutMs: 10 * 60 * 1000,
        message: [
          "Atualiza o Dashboard do Modo Proativo (este Space) com o estado real e atual da prospecção do dono do painel. Responde em português.",
          "",
          `Fontes que tu pode ler: memória e chats recentes de quem usa o painel (${config.nome}); os e-mails conectados (pessoal e da empresa, quando houver) procurando projeto novo e resposta de 99Freelas, Workana e LinkedIn desde a última conferência; estado conhecido de LinkedIn, Workana e 99Freelas; rotina de social selling no Instagram (${instagramDoPainel(config)}).`,
          "O painel é o aviso: projeto novo que chegou por e-mail entra NA HORA como aguardando_decisao, com título, plataforma, link do projeto quando o e-mail trouxer e a data/hora que chegou na explanation. Não espera conversa no chat e não depende do dono do painel pedir atualização. Resposta de cliente a proposta enviada muda a etapa pra respondeu na mesma conferência.",
          "",
          "Regras duras:",
          "- Só registra número, proposta ou resposta com evidência e data. Sem evidência, não inventa: deixa de fora.",
          `- Separação das abas: a taxa de resposta do topo é só das plataformas de freela (99Freelas, Workana e LinkedIn), calculada de propostas enviadas. Instagram tem aba própria: atividade e conversas dos dois perfis entram sempre com platform 'Instagram empresa' ou 'Instagram pessoal', nunca misturadas nos freelas. Esses dois valores são ids fixos do painel, não os @ reais: 'Instagram empresa' é a vaga da conta da empresa (${config.instagramEmpresa || "sem @ configurado"}) e 'Instagram pessoal' é a vaga da conta pessoal (${config.instagramPessoal || "sem @ configurado"}). Vaga sem @ configurado não recebe nada. Aquecimento do Instagram entra como prospected (novas do dia) e resposta como responses, por perfil e dia.`,
          `- Cartão com o título "${TITULO_TESTE}" é só pra testar o botão Aprovar: não mexe nele, não confere e não manda de volta no saveRefresh.`,
          "- Não guarda nome, telefone nem conversa de lead: prospecção em massa entra só como contagem agregada por plataforma e dia (activity).",
          "- Não envia proposta, DM, e-mail nem mensagem pra ninguém. Só atualiza o dashboard. Proposta aprovada e agendada no painel é enviada pelo próprio painel na hora combinada: não cria agendamento externo pra ela nem marca como enviada antes de sair.",
          "- Lista única: todas as aguardando_decisao ficam numa lista só, qualquer nota, ordenada da maior pra menor com a nota ao lado do cartão; a pipeline no topo filtra por etapa (esperando aprovação, esperando análise, pendentes de envio com o porquê, enviadas...). Não existe mais separar 'lista do dia' de 'fora da lista' nem teto de 10. Cartão que o dono do painel pediu pra conferir no painel fica em destaque até ele decidir (nunca infla nota pra segurar cartão, e nunca tira um cartão em destaque da decisão dele mudando a etapa sem evidência). Cartão novo de freela NÃO entra sem nota: toda oportunidade nova entra com score de 0 a 10, nota_motivo (por que essa nota, em palavras simples), analise.conclusao curta e verdict ('propor', 'conferir_antes' ou 'nao_propor'). Pra dar a nota, abre o projeto/e-mail e confere preço, pedido, quantas propostas já tem e se você já fez algo parecido, com data e hora da leitura. Nota abaixo de 7 entra do mesmo jeito, com nota e motivo, na mesma lista. Conversa de Instagram não leva nota.",
          `- Liberação real do envio: ao analisar cartão novo ou do backlog, confere na plataforma se ele ainda está em exclusividade ou se a cota trava o envio e manda liberacao_em com dia e hora exatos da liberação ('AAAA-MM-DDTHH:MM', fuso ${config.fuso}); já liberado, manda liberacao_em null. Sem hora exata na plataforma, deixa liberacao_em de fora: NUNCA inventa 'amanhã às 09:00' nem usa dueDate como horário de envio.`,
          "- Nota 7 ou mais aguardando decisão já entra com o rascunho da proposta escrito no campo rascunho: texto pronto pra aprovar, citando algo específico que este lead pediu (detalhe do pedido dele, não frase genérica) e sem repetir os outros rascunhos aguardando aprovação, nenhum acima de 70% de semelhança com outro (compara dois a dois antes de entregar; o servidor recusa acima de 70%). Gravar o rascunho NÃO é enviar: não envia, não aprova e não agenda nada. Sem nota, sem motivo ou nota 7+ sem rascunho, o saveRefresh recusa o cartão novo: completa a análise e chama de novo, sem deixar o projeto de fora por isso.",
          "- Backlog: cartão aguardando decisão que ainda está sem nota, ou com nota 7+ e sem rascunho, é analisado nesta conferência (mesmo título+plataforma pra atualizar o mesmo cartão) e volta com score, nota_motivo e, se for 7+, rascunho citando o pedido. Prioriza esses antes de projeto novo de nota baixa.",
          "- Faltando conferir algo, manda checkLabel dizendo exatamente o que olhar e checkUrl com a rota direta; nunca um 'confira isso' solto.",
          "- A análise vai SEMPRE nos nomes do contrato do painel: analise.bom, analise.ruim e analise.conclusao, junto de score e nota_motivo. Análise gravada só como goodPoints/badPoints/explanation aparece incompleta no painel, porque ele lê só analise.bom, analise.ruim e analise.conclusao. Junto do veredito vão SEMPRE os dois lados: analise.bom ('O que está a favor') e analise.ruim ('O que está contra'), um motivo por linha, de 1 a 4 linhas por lado, cada linha com o fato conferido e o que ele muda pra decisão. Nunca junta três motivos numa frase com vírgulas. Lado sem nada de verdade: 'Nada a favor que eu tenha visto.' ou 'Nada contra que eu tenha visto.', sem inventar motivo pra preencher.",
          "- Linguagem simples em tudo que escrever no painel: palavras do dia a dia, frases curtas, sem jargão ('risco alto', 'escopo', 'concorrência' sem traduzir). Quem lê não é técnico e tem que entender de primeira, sem perguntar no chat.",
          "- Se uma proposta preparada já foi enviada, muda o stage pra proposta_enviada; se responderam, respondeu; reunião marcada, reuniao; fechou, fechado; descartada por ele, descartado. Etapa e situação do envio têm que contar a mesma história: o cartão mostra uma frase só ('Foi enviada' ou 'Ainda NÃO foi enviada'), então nunca deixa proposta enviada como proposta_preparada nem preparada como proposta_enviada.",
          "- Trabalho do dia: tarefa é só ação real de hoje que não está num cartão (aquecimento nas duas contas, responder cliente). NUNCA cria tarefa de decidir projeto, de envio agendado, de conferir envio ou de analisar projeto: decisão, agendamento e análise moram no cartão, e tarefa repetindo cartão vira duplicada que fica pendente depois do fato. Tarefa de conferir é tua, não dele: o que dá pra conferir nesta atualização, confere agora e registra o resultado no cartão/atividade, sem criar tarefa 'conferir X'. Se a mesma tarefa já está pendente com outra frase, não cria outra: o servidor compara o assunto e recusa duplicada, mas não manda duplicada mesmo assim. Poucas tarefas, só as reais de hoje.",
          "- Todo número com a data dele nas notas/explicações.",
          "",
          "Entrega chamando a ação saveRefresh deste Space com summary curto e as listas opportunities, activity e tasks (pode mandar lista vazia no que não mudou). Oportunidade que já existe é casada por título+plataforma, então usa o mesmo título pra atualizar em vez de duplicar.",
        ].join("\n"),
        });
      } catch {
        // Sem agente disponível agora, mantém os dados guardados e o
        // estado anterior; a próxima conferência tenta de novo.
        status = await refreshStatus(ctx, REFRESH_KEY);
      }
      ctx.invalidateQueries();
      return { status };
    },
  }),

  saveRefresh: defineAction({
    description:
      "Grava o resultado da atualização do agente no dashboard, mesclando com o que já existe sem apagar edições do dono do painel. Cartão novo de freela só entra com nota (score) e nota_motivo; nota 7+ aguardando decisão exige rascunho escrito citando o pedido, sem passar de 70% de semelhança com os outros aguardando aprovação. Gravar rascunho não envia nada.",
    request: z.object({
      summary: z.string().trim().max(600),
      opportunities: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(160),
            platform: platformSchema,
            stage: stageSchema,
            valueMin: z.number().int().min(0).nullable().optional(),
            valueMax: z.number().int().min(0).nullable().optional(),
            score: z.number().int().min(0).max(10).nullable().optional(),
            nextAction: z.string().trim().max(300).optional(),
            explanation: z.string().trim().max(600).optional(),
            dueDate: dateSchema.nullable().optional(),
            sourceUrl: z.string().trim().max(500).nullable().optional(),
            verdict: z.enum(["", "propor", "conferir_antes", "nao_propor"]).optional(),
            goodPoints: z.string().trim().max(900).optional(),
            badPoints: z.string().trim().max(900).optional(),
            // Contrato da análise: analise.bom, analise.ruim, analise.conclusao.
            analise: analiseSchema.optional(),
            // Lista única: motivo da nota e rascunho da proposta.
            // Cartão novo de freela sem score/nota_motivo (e sem
            // rascunho, se nota 7+ aguardando) é recusado.
            nota_motivo: z.string().trim().max(600).optional(),
            rascunho: z.string().trim().max(6000).optional(),
            rascunho_em: z.string().trim().max(40).nullable().optional(),
            checkLabel: z.string().trim().max(160).optional(),
            checkUrl: z.string().trim().max(500).nullable().optional(),
            // Liberação real conferida; omitir = não mexe na gravada.
            liberacao_em: dateTimeSchema.nullable().optional(),
          }),
        )
        .max(50),
      activity: z
        .array(
          z.object({
            date: dateSchema,
            platform: platformSchema,
            prospected: z.number().int().min(0).max(100000),
            proposalsSent: z.number().int().min(0).max(100000),
            responses: z.number().int().min(0).max(100000),
            notes: z.string().trim().max(300),
          }),
        )
        .max(50),
      tasks: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(200),
            date: dateSchema,
            platform: z.string().trim().max(60),
          }),
        )
        .max(30),
    }),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx, args) {
      // Entrada da lista única: cartão novo de freela sem nota, sem
      // motivo ou nota 7+ sem rascunho não entra. Recusa antes de
      // gravar qualquer coisa, dizendo o que falta, pra tarefa
      // completar a análise e chamar de novo com o cartão inteiro.
      const dbPre = ctx.db<typeof schema>();
      const existentes = await dbPre.select().from(schema.opportunities);
      const listaAtual = await rascunhosDaLista(ctx);
      for (const opp of args.opportunities) {
        // Cartão de teste: o save também pula, então nada a validar.
        if (ehCartaoTeste(opp)) continue;
        const match = existentes.find(
          (o) =>
            !ehCartaoTeste(o) &&
            o.platform === opp.platform &&
            o.title.trim().toLowerCase() === opp.title.trim().toLowerCase(),
        );
        if (!match) {
          validarEntradaLista(opp);
        }
        const rascunhoNovo = opp.rascunho?.trim() ?? "";
        const scoreFinal = opp.score !== undefined ? opp.score : match?.score;
        if (
          rascunhoNovo &&
          opp.stage === "aguardando_decisao" &&
          scoreFinal !== null &&
          scoreFinal !== undefined &&
          scoreFinal >= 7 &&
          !INSTAGRAM_PLATFORMS.includes(opp.platform)
        ) {
          validarRascunhoNaoRepete(
            opp.title,
            rascunhoNovo,
            listaAtual.filter((o) => o.id !== match?.id),
          );
          // Rascunho novo deste lote também entra na comparação dos próximos.
          listaAtual.push({ id: match?.id ?? -1, title: opp.title, rascunho: rascunhoNovo });
        }
      }
      const status = await finishBackgroundRefresh(ctx, REFRESH_KEY, {
        label: "dashboard do Modo Proativo",
        data: args,
        isEmpty: () => false,
        save: async (data) => {
          const db = ctx.db<typeof schema>();
          const existingOpps = await db.select().from(schema.opportunities);
          for (const opp of data.opportunities) {
            // Cartão de teste é só do painel: a atualização não cria nem mexe.
            if (ehCartaoTeste(opp)) continue;
            const match = existingOpps.find(
              (o) =>
                !ehCartaoTeste(o) &&
                o.platform === opp.platform &&
                o.title.trim().toLowerCase() === opp.title.trim().toLowerCase(),
            );
            if (match) {
              const atual = analiseOf(match);
              // Decisão do dono do painel manda: atualização automática
              // não ressuscita descartado/fechado nem rebaixa enviada.
              const etapaFinal =
                match.stage === "descartado" || match.stage === "fechado"
                  ? match.stage
                  : ETAPAS_ENVIADAS.includes(match.stage) &&
                      !ETAPAS_ENVIADAS.includes(opp.stage)
                    ? match.stage
                    : opp.stage;
              await db
                .update(schema.opportunities)
                .set({
                  stage: etapaFinal,
                  ...envioCoerenteComEtapa(etapaFinal, match),
                  ...(etapaFinal !== "aguardando_decisao"
                    ? { conferenciaPedidaEm: null }
                    : {}),
                  valueMin: opp.valueMin !== undefined ? opp.valueMin : match.valueMin,
                  valueMax: opp.valueMax !== undefined ? opp.valueMax : match.valueMax,
                  score: opp.score !== undefined ? opp.score : match.score,
                  nextAction: opp.nextAction ?? match.nextAction,
                  dueDate: opp.dueDate !== undefined ? opp.dueDate : match.dueDate,
                  sourceUrl: opp.sourceUrl !== undefined ? opp.sourceUrl : match.sourceUrl,
                  verdict: opp.verdict !== undefined ? opp.verdict : match.verdict,
                  // Contrato analise.bom/ruim/conclusao + espelho antigo,
                  // sem apagar análise que já estava gravada.
                  ...resolveAnalise({
                    analise: opp.analise,
                    goodPoints: opp.goodPoints ?? atual.bom,
                    badPoints: opp.badPoints ?? atual.ruim,
                    explanation: opp.explanation ?? atual.conclusao,
                  }),
                  checkLabel:
                    opp.verdict && opp.verdict !== "conferir_antes" && opp.checkLabel === undefined
                      ? ""
                      : opp.checkLabel !== undefined
                        ? opp.checkLabel
                        : match.checkLabel,
                  checkUrl:
                    opp.verdict && opp.verdict !== "conferir_antes" && opp.checkUrl === undefined
                      ? null
                      : opp.checkUrl !== undefined
                        ? opp.checkUrl
                        : match.checkUrl,
                  liberacaoEm:
                    opp.liberacao_em !== undefined ? opp.liberacao_em : match.liberacaoEm,
                  notaMotivo:
                    opp.nota_motivo !== undefined && opp.nota_motivo
                      ? opp.nota_motivo
                      : match.notaMotivo,
                  // Rascunho vazio não apaga o texto guardado; texto
                  // novo grava rascunho_em (o que veio ou agora).
                  ...(opp.rascunho?.trim()
                    ? {
                        rascunho: opp.rascunho.trim(),
                        rascunhoEm:
                          opp.rascunho.trim() !== rascunhoOf(match)
                            ? opp.rascunho_em || new Date().toISOString()
                            : match.rascunhoEm,
                        proposalText: opp.rascunho.trim(),
                      }
                    : {}),
                  updatedAt: new Date(),
                })
                .where(eq(schema.opportunities.id, match.id));
            } else {
              await db.insert(schema.opportunities).values({
                title: opp.title,
                platform: opp.platform,
                stage: opp.stage,
                valueMin: opp.valueMin ?? null,
                valueMax: opp.valueMax ?? null,
                score: opp.score ?? null,
                nextAction: opp.nextAction ?? "",
                dueDate: opp.dueDate ?? null,
                sourceUrl: opp.sourceUrl ?? null,
                verdict: opp.verdict ?? "",
                ...resolveAnalise(opp),
                checkLabel: opp.checkLabel ?? "",
                checkUrl: opp.checkUrl ?? null,
                liberacaoEm: opp.liberacao_em ?? null,
                notaMotivo: opp.nota_motivo ?? "",
                rascunho: opp.rascunho?.trim() ?? "",
                rascunhoEm: opp.rascunho?.trim()
                  ? opp.rascunho_em || new Date().toISOString()
                  : null,
                proposalText: opp.rascunho?.trim() ?? "",
              });
            }
          }

          const existingActivity = await db.select().from(schema.activityLogs);
          for (const act of data.activity) {
            const match = existingActivity.find(
              (a) => a.date === act.date && a.platform === act.platform,
            );
            if (match) {
              await db
                .update(schema.activityLogs)
                .set({ ...act, updatedAt: new Date() })
                .where(eq(schema.activityLogs.id, match.id));
            } else {
              await db.insert(schema.activityLogs).values(act);
            }
          }

          // Tarefa duplicada não nasce: a trava antiga só
          // pegava título idêntico no mesmo dia, então cada rodada da
          // atualização criava a mesma tarefa com outra frase. Agora
          // compara o assunto contra pendente de qualquer dia e feita
          // do dia, inclusive dentro do mesmo lote, e tarefa que só
          // repete o cartão (decidir/enviar já resolvido ou agendado)
          // nem entra: a decisão e o envio moram no cartão.
          const oppsAgora = await db.select().from(schema.opportunities);
          for (const task of data.tasks) {
            const jaResolvida = tarefaResolvidaPeloFato(
              {
                id: 0,
                title: task.title,
                date: task.date,
                platform: task.platform,
                done: false,
                checkStatus: "",
                checkNote: "",
                checkStartedAt: null,
                createdAt: new Date(),
              },
              oppsAgora,
              task.date,
            );
            if (jaResolvida) continue;
            await inserirTarefaSemDuplicar(ctx, task);
          }
        },
      });
      // Gravou fato novo: fecha tarefa que ele resolveu e manda
      // conferir o que o agente pode conferir, sem esperar vencer.
      const config = await readConfig(ctx);
      const hoje = hojeNoFuso(config.fuso);
      await reconcileTasks(ctx, hoje).catch(() => 0);
      await dispatchCheckableTasks(ctx, hoje).catch(() => 0);
      ctx.invalidateQueries();
      return { status };
    },
  }),
} satisfies ActionsModule;
