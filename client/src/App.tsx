/**
 * Dashboard do Modo Proativo (Space `dashboard-do-modo-proativo`).
 * Visual claro "modo editor", calmo, com uma cor de destaque.
 * Tema com escolha salva: claro/branco ou escuro/cinza,
 * como na área de membros. Escuro é cinza, nunca preto. A escolha fica
 * guardada no servidor (setTema), não só no aparelho: antes ela voltava
 * para claro sozinha quando o localStorage sumia.
 * Duas abas: Freelas (99Freelas, Workana, LinkedIn), com a
 * taxa de resposta só dessas plataformas, e Instagram (perfil da
 * empresa e perfil pessoal), com aquecimento, respostas e próximos passos separados.
 * React 19 + Tailwind 4 + Recharts. Tema em ./theme.css.
 *
 * `callAction` logo abaixo é o adaptador para as ações reais deste Space
 * (client/src/api.ts). O resto do arquivo só conversa com o servidor por ela.
 */
import { contarPotencial, dataHora, NOTA_POTENCIAL, temPotencial } from "./potencial";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import {
Bar,
BarChart,
CartesianGrid,
Legend,
ResponsiveContainer,
Tooltip,
XAxis,
YAxis,
} from "recharts";
import { api, type ApiResponse } from "./api";
import {
  CAMPOS_DO_CARTAO,
  CAMPOS_DO_SERVICO,
  CARTAO_VAZIO,
  SERVICO_VAZIO,
  camposQueFaltam,
  limparCampo,
  preencherModelo,
  type CampoDoCartao,
  type CamposDoCartao,
  type CamposDoServico,
} from "./resposta";
import {
  checarRascunho,
  liberaAprovar,
  respostaDe,
  resumoDaChecagem,
  type ItemDaChecagem,
  type Respostas,
} from "./checagem";
import "./theme.css";

const FIELDS = actionFields<typeof Actions>();

/* ------------------------------------------------------------------ */
/* Ponte com o servidor (server/src/actions.ts)                        */
/* ------------------------------------------------------------------ */

export type ActionName =
  | "getDashboard"
  | "refreshDashboard"
  | "saveRefresh"
  | "seedInitial"
  | "addOpportunity"
  | "updateOpportunity"
  | "deleteOpportunity"
  | "setStage"
  | "requestAnalysis"
  | "clearDecisionPin"
  | "saveRascunho"
  | "approveAndPrepare"
  | "criarCartaoTeste"
  | "addTask"
  | "toggleTask"
  | "deleteTask"
  | "logActivity"
  | "deleteActivity";

/**
 * Adaptador para as ações reais deste Space (client/src/api.ts).
 *
 * O código integrado fala um formato genérico (value, muse_note, next_step,
 * atividade por kind/quantity, ids como texto). O servidor guarda o formato
 * real (valueMin/valueMax, score, explanation, nextAction, dueDate,
 * sourceUrl; atividade agregada por dia/plataforma em
 * prospected/proposalsSent/responses/notes; ids numéricos). A tradução fica
 * só aqui dentro, sem ação nova no servidor e sem perder campo guardado:
 * editar uma oportunidade preserva faixa de valor, nota, prazo e link, que
 * o formulário integrado não mostra.
 */
type DashboardResponse = ApiResponse<typeof api, "getDashboard">;
type ServerOpportunity = DashboardResponse["opportunities"][number];
type ServerActivity = DashboardResponse["activity"][number];
type ServerPlatform = ServerOpportunity["platform"];
type ServerStage = ServerOpportunity["stage"];

let opportunityCache = new Map<number, ServerOpportunity>();
let activityCache: ServerActivity[] | null = null;

const SEED_FLAG = "modo-proativo-seed-verificado";
let seedChecked = false;
function seedAlreadyHandled(): boolean {
  if (seedChecked) return true;
  try {
    return window.localStorage.getItem(SEED_FLAG) === "1";
  } catch {
    return false;
  }
}
function markSeedHandled() {
  seedChecked = true;
  try {
    window.localStorage.setItem(SEED_FLAG, "1");
  } catch {
    // Sem armazenamento local, vale só a trava desta sessão.
  }
}

function localToday(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function remember(raw: DashboardResponse) {
  opportunityCache = new Map(raw.opportunities.map((o) => [o.id, o]));
  activityCache = raw.activity;
  // Painel que já tem dado nunca volta a semear, mesmo se um dia esvaziar.
  if (raw.opportunities.length || raw.tasks.length || raw.activity.length) {
    markSeedHandled();
  }
}

async function fetchRaw(): Promise<DashboardResponse> {
  const raw = await api.getDashboard({ today: localToday() });
  remember(raw);
  return raw;
}

/** Uma linha agregada do servidor vira até três registros por tipo. */
function explodeActivity(rows: ServerActivity[]) {
  const out: {
    id: string;
    date: string;
    platform: string;
    kind: string;
    quantity: number;
    note: string | null;
  }[] = [];
  for (const row of rows) {
    let noteUsed = false;
    const push = (kind: string, quantity: number) => {
      if (quantity <= 0) return;
      out.push({
        id: `${row.id}:${kind}`,
        date: row.date,
        platform: row.platform,
        kind,
        quantity,
        note: !noteUsed && row.notes ? row.notes : null,
      });
      noteUsed = true;
    };
    push("prospectado", row.prospected);
    push("proposta", row.proposalsSent);
    push("resposta", row.responses);
    if (!noteUsed && row.notes) {
      out.push({
        id: `${row.id}:outro`,
        date: row.date,
        platform: row.platform,
        kind: "outro",
        quantity: 0,
        note: row.notes,
      });
    }
  }
  return out;
}

async function fetchDashboard() {
  const raw = await fetchRaw();
  return {
    opportunities: raw.opportunities.map((o) => ({
      id: o.id,
      title: o.title,
      platform: o.platform,
      stage: o.stage,
      // Piso da faixa, como o placar já mostrava; o teto fica preservado.
      value: o.valueMin,
      // Contrato do painel: o cartão lê analise.conclusao, analise.bom
      // e analise.ruim. Os campos antigos são só espelho/reserva.
      analise: o.analise,
      muse_note: o.analise.conclusao || o.explanation || null,
      next_step: o.nextAction || null,
      score: o.score,
      value_max: o.valueMax,
      source_url: o.sourceUrl,
      due_date: o.dueDate,
      analysis_status: o.analysisStatus,
      // Contrato do rascunho: rascunho manda; proposalText antigo é o
      // mesmo texto e conta como rascunho do cartão.
      nota_motivo: o.nota_motivo || null,
      rascunho: o.rascunho,
      rascunho_em: o.rascunho_em,
      created_at: o.created_at,
      proposal_text: o.rascunho || o.proposalText || null,
      send_status: o.sendStatus,
      send_attempts: o.send_attempts,
      next_retry_at: o.next_retry_at,
      scheduled_for: o.scheduledFor,
      workflow_note: o.workflowNote || null,
      verdict: o.verdict || null,
      good_points: o.analise.bom || o.goodPoints || null,
      bad_points: o.analise.ruim || o.badPoints || null,
      check_label: o.checkLabel || null,
      check_url: o.checkUrl,
      conferencia_pedida_em: o.conferencia_pedida_em,
      liberacao_em: o.liberacao_em,
      updated_at: o.updatedAt,
      // Cartão de teste: sem esta linha o selo nunca aparece.
      teste: o.teste,
    })),
    tasks: raw.tasks,
    activities: explodeActivity(raw.activity),
    // "Atualizado às HH:MM": última atualização em segundo plano; se ela
    // nunca rodou, vale a última mexida real nos dados (lastUpdatedAt).
    refreshedAt: raw.status.asOf ?? raw.lastUpdatedAt,
    statusAsOf: raw.status.asOf,
    statusRunning: raw.status.running,
    tema: raw.tema,
    config: raw.config,
  };
}

function opportunityPayload(args: Record<string, unknown>, cached?: ServerOpportunity) {
  const rawValue = typeof args.value === "number" && Number.isFinite(args.value)
    ? Math.max(0, Math.round(args.value))
    : null;
  const valueMax =
    rawValue !== null && cached?.valueMax != null && cached.valueMax >= rawValue
      ? cached.valueMax
      : rawValue;
  const bom =
    typeof args.good_points === "string" ? args.good_points : cached?.analise.bom ?? cached?.goodPoints ?? "";
  const ruim =
    typeof args.bad_points === "string" ? args.bad_points : cached?.analise.ruim ?? cached?.badPoints ?? "";
  const conclusao = String(args.muse_note ?? "");
  return {
    title: String(args.title ?? ""),
    platform: String(args.platform ?? "Outro") as ServerPlatform,
    stage: String(args.stage ?? "aguardando_decisao") as ServerStage,
    valueMin: rawValue,
    valueMax,
    score:
      typeof args.score === "number" && Number.isFinite(args.score)
        ? Math.max(0, Math.min(10, Math.round(args.score)))
        : cached?.score ?? null,
    nota_motivo:
      typeof args.nota_motivo === "string" ? args.nota_motivo : cached?.nota_motivo ?? "",
    rascunho:
      typeof args.rascunho === "string" && args.rascunho.trim()
        ? args.rascunho
        : cached?.rascunho ?? cached?.proposalText ?? undefined,
    nextAction: String(args.next_step ?? ""),
    explanation: conclusao,
    dueDate: cached?.dueDate ?? null,
    sourceUrl: cached?.sourceUrl ?? null,
    verdict: (typeof args.verdict === "string" ? args.verdict : cached?.verdict ?? "") as
      | ""
      | "propor"
      | "conferir_antes"
      | "nao_propor",
    goodPoints: bom,
    badPoints: ruim,
    // Contrato do painel: grava sempre analise.bom/ruim/conclusao.
    analise: { bom, ruim, conclusao },
    checkLabel: typeof args.check_label === "string" ? args.check_label : cached?.checkLabel ?? "",
    checkUrl:
      typeof args.check_url === "string" && args.check_url
        ? args.check_url
        : args.check_url === null
          ? null
          : cached?.checkUrl ?? null,
    liberacao_em:
      typeof args.liberacao_em === "string" && args.liberacao_em
        ? args.liberacao_em
        : args.liberacao_em === null
          ? null
          : cached?.liberacao_em ?? null,
  };
}

async function callAction<T = unknown>(name: ActionName, args: Record<string, unknown> = {}): Promise<T> {
  switch (name) {
    case "getDashboard":
      return (await fetchDashboard()) as T;
    case "seedInitial": {
      if (seedAlreadyHandled()) return { seeded: false } as T;
      const result = await api.seedInitial({});
      markSeedHandled();
      return result as T;
    }
    case "refreshDashboard": {
      // A atualização roda em segundo plano no servidor; espera terminar
      // para o painel reler já com o dado novo (teto abaixo do timeout).
      const { status } = await api.refreshDashboard({});
      if (!status.running) return { status } as T;
      const deadline = Date.now() + 9 * 60 * 1000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10000));
        const raw = await fetchRaw();
        if (!raw.status.running) {
          if (raw.status.error) {
            throw new Error(
              "A última atualização não completou. Os dados abaixo são os últimos confirmados.",
            );
          }
          return { status: raw.status } as T;
        }
      }
      throw new Error(
        "A atualização está demorando mais que o normal; os dados abaixo seguem valendo.",
      );
    }
    case "addOpportunity": {
      const payload = opportunityPayload(args);
      if (payload.score === null) {
        throw new Error("Cartão não entra sem nota: dá uma nota de 0 a 10 e o motivo dela.");
      }
      return (await api.addOpportunity({ ...payload, score: payload.score })) as T;
    }
    case "updateOpportunity": {
      const id = Number(args.id);
      if (!opportunityCache.has(id)) await fetchRaw();
      return (await api.updateOpportunity({
        id,
        ...opportunityPayload(args, opportunityCache.get(id)),
      })) as T;
    }
    case "deleteOpportunity":
      return (await api.deleteOpportunity({ id: Number(args.id) })) as T;
    case "setStage":
      return (await api.setStage({
        id: Number(args.id),
        stage: String(args.stage) as ServerStage,
      })) as T;
    case "addTask":
      return (await api.addTask({
        title: String(args.title ?? ""),
        date: String(args.date ?? localToday()),
        platform: String(args.platform ?? ""),
      })) as T;
    case "toggleTask":
      return (await api.toggleTask({ id: Number(args.id), done: Boolean(args.done) })) as T;
    case "deleteTask":
      return (await api.deleteTask({ id: Number(args.id) })) as T;
    case "logActivity": {
      // O servidor guarda um total por dia/plataforma: soma no que já existe
      // em vez de sobrescrever. Convite e aquecimento contam como
      // prospectados; proposta fica só como registro, fora da taxa.
      if (activityCache === null) await fetchRaw();
      const date = String(args.date ?? localToday());
      const platform = String(args.platform ?? "Outro") as ServerPlatform;
      const kind = String(args.kind ?? "outro");
      const quantity = Math.max(0, Math.floor(Number(args.quantity) || 0));
      const existing = (activityCache ?? []).find(
        (a) => a.date === date && a.platform === platform,
      );
      const next = {
        date,
        platform,
        prospected: existing?.prospected ?? 0,
        proposalsSent: existing?.proposalsSent ?? 0,
        responses: existing?.responses ?? 0,
        notes: existing?.notes ?? "",
      };
      if (kind === "prospectado" || kind === "convite" || kind === "aquecimento") {
        next.prospected += quantity;
      } else if (kind === "resposta") {
        next.responses += quantity;
      } else if (kind === "proposta") {
        next.proposalsSent += quantity;
      }
      const note = String(args.note ?? "").trim();
      const noteText = kind === "outro" ? (note ? `Outro (${quantity}): ${note}` : `Outro: ${quantity}`) : note;
      if (noteText) {
        next.notes = next.notes ? `${next.notes} · ${noteText}` : noteText;
        if (next.notes.length > 300) next.notes = next.notes.slice(-300);
      }
      const result = await api.logActivity(next);
      activityCache = [
        ...(activityCache ?? []).filter((a) => a.id !== existing?.id),
        { id: existing?.id ?? 0, ...next },
      ];
      return result as T;
    }
    case "deleteActivity": {
      // O id vem como "<linha>:<tipo>": zera só aquele tipo na linha do dia.
      const [rowIdText, kind] = String(args.id).split(":");
      const rowId = Number(rowIdText);
      if (!kind) return (await api.deleteActivity({ id: rowId })) as T;
      if (activityCache === null) await fetchRaw();
      const row = (activityCache ?? []).find((a) => a.id === rowId);
      if (!row) return { ok: true } as T;
      const next = {
        date: row.date,
        platform: row.platform,
        prospected: kind === "prospectado" ? 0 : row.prospected,
        proposalsSent: kind === "proposta" ? 0 : row.proposalsSent,
        responses: kind === "resposta" ? 0 : row.responses,
        notes: kind === "outro" ? "" : row.notes,
      };
      if (!next.prospected && !next.proposalsSent && !next.responses && !next.notes) {
        const result = await api.deleteActivity({ id: rowId });
        activityCache = (activityCache ?? []).filter((a) => a.id !== rowId);
        return result as T;
      }
      const result = await api.logActivity(next);
      activityCache = (activityCache ?? []).map((a) => (a.id === rowId ? { id: rowId, ...next } : a));
      return result as T;
    }
    case "requestAnalysis":
      return (await api.requestAnalysis({ id: Number(args.id) })) as T;
    case "clearDecisionPin":
      return (await api.clearDecisionPin({ id: Number(args.id) })) as T;
    case "saveRascunho":
      // Só grava o texto do rascunho no cartão: não envia, não aprova,
      // não agenda e não muda etapa nem status do envio.
      return (await api.saveRascunho({
        id: Number(args.id),
        rascunho: String(args.rascunho ?? ""),
      })) as T;
    case "approveAndPrepare":
      return (await api.approveAndPrepare({
        id: Number(args.id),
        mode: args.mode === "agendar" ? "agendar" : "agora",
        scheduledFor: typeof args.scheduledFor === "string" ? args.scheduledFor : null,
      })) as T;
    case "criarCartaoTeste":
      // Cartão de teste: aprovar nele não envia nada.
      return (await api.criarCartaoTeste({})) as T;
    case "saveRefresh":
      throw new Error("saveRefresh é só do servidor.");
  }
}

/* ------------------------------------------------------------------ */
/* Tipos e domínio                                                     */
/* ------------------------------------------------------------------ */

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
export type Stage = (typeof STAGES)[number];

const STAGE_LABEL: Record<Stage, string> = {
  aguardando_decisao: "Aguardando decisão",
  proposta_preparada: "Proposta preparada",
  proposta_enviada: "Proposta enviada",
  respondeu: "Respondeu",
  reuniao: "Reunião",
  fechado: "Fechado",
  sem_resposta: "Sem resposta",
  descartado: "Descartado",
};

/** Próxima etapa no avanço de um toque. Etapas finais não avançam. */
const NEXT_STAGE: Partial<Record<Stage, Stage>> = {
  aguardando_decisao: "proposta_preparada",
  proposta_preparada: "proposta_enviada",
  proposta_enviada: "respondeu",
  respondeu: "reuniao",
  reuniao: "fechado",
};

/** Etapas em que a proposta já saiu (entra no denominador da taxa). */
const SENT: Stage[] = ["proposta_enviada", "respondeu", "reuniao", "fechado", "sem_resposta"];
/** Etapas em que houve resposta (entra no numerador da taxa). */
const REPLIED: Stage[] = ["respondeu", "reuniao", "fechado"];
/** Pipeline aberto: soma valor. */
const OPEN: Stage[] = ["aguardando_decisao", "proposta_preparada", "proposta_enviada", "respondeu", "reuniao"];

export const PLATFORMS = [
  "99Freelas",
  "Workana",
  "LinkedIn",
  "Instagram empresa",
  "Instagram pessoal",
  "WhatsApp",
  "Outro",
] as const;


/**
 * a taxa de resposta do topo é
 * só das plataformas de freela (99Freelas, Workana e LinkedIn). Instagram
 * tem aba própria, com aquecimento e respostas dos dois perfis, e nunca
 * entra nessa taxa.
 */
export const FREELA_PLATFORMS = ["99Freelas", "Workana", "LinkedIn"] as const;
export const INSTAGRAM_PLATFORMS = ["Instagram empresa", "Instagram pessoal"] as const;
const isInstagram = (platform: string) =>
  (INSTAGRAM_PLATFORMS as readonly string[]).includes(platform);

/**
 * Os ids "Instagram empresa" e "Instagram pessoal" continuam como
 * estão, porque são o valor gravado nos cartões. Na tela eles são só as vagas
 * "empresa" e "pessoal": o @ que aparece vem da Configuração de quem usa o
 * painel, pra o painel de outro cliente não mostrar os @ de outra pessoa. Sem @
 * configurado, aparece "empresa" ou "pessoal".
 */
let configDaTela: PanelConfig | undefined;
function lembrarConfigDaTela(config: PanelConfig | undefined) {
  configDaTela = config;
}
/** Serviço do dono do painel no modelo de resposta, igual em todos os cartões (vem do servidor). */
const ServicoDaTela = createContext<CamposDoServico>(SERVICO_VAZIO);
function arrobaDaVaga(platform: string, config: PanelConfig | undefined = configDaTela): string {
  const empresa = platform === INSTAGRAM_PLATFORMS[0];
  const arroba = (empresa ? config?.instagramEmpresa : config?.instagramPessoal)?.trim();
  return arroba || (empresa ? "empresa" : "pessoal");
}
/** Nome da plataforma como aparece na tela (Instagram com o @ configurado). */
export function rotuloPlataforma(platform: string, config: PanelConfig | undefined = configDaTela): string {
  return isInstagram(platform) ? `Instagram ${arrobaDaVaga(platform, config)}` : platform;
}
/** Versão curta, usada no histórico e nas métricas. */
function rotuloCurto(platform: string): string {
  return isInstagram(platform) ? `IG ${arrobaDaVaga(platform).replace(/^@/, "")}` : platform;
}
const isFreelaRate = (platform: string) =>
  (FREELA_PLATFORMS as readonly string[]).includes(platform);
/** Plataformas da aba principal (tudo que não é Instagram). */
const MAIN_PLATFORMS = PLATFORMS.filter((p) => !isInstagram(p));

export interface Opportunity {
  id: string;
  title: string;
  platform: string;
  stage: Stage;
  value: number | null;
  muse_note: string | null;
  next_step: string | null;
  score?: number | null;
  value_max?: number | null;
  source_url?: string | null;
  due_date?: string | null;
  analysis_status?: string;
  proposal_text?: string | null;
  send_status?: string;
  /** Fila da nuvem: tentativas automáticas e próxima tentativa (ISO). */
  send_attempts?: number | null;
  next_retry_at?: string | null;
  scheduled_for?: string | null;
  workflow_note?: string | null;
  /** Veredito em linguagem simples: propor, conferir_antes ou nao_propor. */
  verdict?: string | null;
  /** Contrato da análise que o cartão lê: bom, ruim e conclusao. */
  analise?: { bom: string; ruim: string; conclusao: string } | null;
  /** Por que sim: um motivo por linha, em palavras simples. */
  good_points?: string | null;
  /** Por que não: um motivo por linha, em palavras simples. */
  bad_points?: string | null;
  /** O que conferir, em palavras simples (ex.: abrir o link e ver o título). */
  check_label?: string | null;
  /** Rota direta pra conferir: link exato do projeto/e-mail. */
  check_url?: string | null;
  /** Motivo da nota, em palavras simples. */
  nota_motivo?: string | null;
  /** Rascunho da proposta já escrito no cartão (contrato). */
  rascunho?: string | null;
  /** Quando o rascunho foi gravado (ISO), se souber. */
  rascunho_em?: string | null;
  created_at?: string;
  updated_at?: string;
  /** Conferência pedida no painel: cartão em destaque até decidir. */
  conferencia_pedida_em?: string | null;
  /** Liberação real do envio conferida na plataforma (AAAA-MM-DDTHH:MM). */
  liberacao_em?: string | null;
  /** Cartão de teste: aprovar não envia nada nem chama agente. */
  teste?: boolean;
}

export interface DayTask {
  id: string;
  title: string;
  done: boolean;
  date?: string;
  platform: string;
  /** Conferência automática da atrasada: "" | conferindo | precisa_decisao | erro. */
  check_status?: string;
  check_note?: string;
}

/** Atividade agregada por plataforma. Nunca guarda nome de lead. */
export type ActivityKind = "prospectado" | "convite" | "resposta" | "aquecimento" | "proposta" | "outro";

export interface ActivityLog {
  id: string;
  date: string;
  platform: string;
  kind: ActivityKind;
  quantity: number;
  note: string | null;
}

interface DashboardData {
  opportunities: Opportunity[];
  tasks: DayTask[];
  activities: ActivityLog[];
  refreshedAt: string | null;
  statusAsOf?: string | null;
  statusRunning?: boolean;
  /** Tema guardado no servidor; null = ainda não escolheu neste painel. */
  tema?: "claro" | "cinza" | null;
  /** Identidade configurável de quem usa o painel. */
  config?: PanelConfig;
  /** Serviço do dono do painel no modelo de resposta ao cliente. */
  modeloResposta?: CamposDoServico;
}

export interface PanelConfig {
  nome: string;
  instagramEmpresa: string;
  instagramPessoal: string;
  fuso: string;
}
const CONFIG_PADRAO: PanelConfig = {
  nome: "Meu painel",
  instagramEmpresa: "",
  instagramPessoal: "",
  fuso: "America/Sao_Paulo",
};

/* As linhas do servidor podem vir com nomes em português ou inglês.
   Normalizamos aqui para não depender do nome exato da coluna. */
type Row = Record<string, unknown>;
const pick = (r: Row, ...keys: string[]) => keys.map((k) => r[k]).find((v) => v !== undefined && v !== null);
const str = (v: unknown, fb = "") => (v === undefined || v === null ? fb : String(v));
const numOrNull = (v: unknown) => (v === undefined || v === null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

function normOpportunity(r: Row): Opportunity {
  const stage = str(pick(r, "stage", "etapa"), "aguardando_decisao") as Stage;
  // Contrato do painel: analise.bom, analise.ruim, analise.conclusao
  // mandam; goodPoints/badPoints/explanation são só espelho antigo.
  const analiseRaw = (r.analise ?? null) as Row | null;
  const analise = analiseRaw
    ? {
        bom: str(analiseRaw.bom),
        ruim: str(analiseRaw.ruim),
        conclusao: str(analiseRaw.conclusao),
      }
    : null;
  return {
    id: str(r.id),
    title: str(pick(r, "title", "titulo", "name", "nome"), "Sem título"),
    platform: str(pick(r, "platform", "plataforma"), "Outro"),
    stage: (STAGES as readonly string[]).includes(stage) ? stage : "aguardando_decisao",
    value: numOrNull(pick(r, "value", "valor", "amount")),
    analise,
    muse_note:
      analise?.conclusao ||
      ((pick(r, "muse_note", "explanation", "explicacao", "why", "nota_muse") as string) ?? null),
    next_step: (pick(r, "next_step", "proximo_passo") as string) ?? null,
    score: numOrNull(pick(r, "score")),
    value_max: numOrNull(pick(r, "value_max")),
    source_url: (pick(r, "source_url") as string) ?? null,
    due_date: (pick(r, "due_date") as string) ?? null,
    analysis_status: str(pick(r, "analysis_status"), "nao_pedida"),
    proposal_text: (pick(r, "proposal_text") as string) ?? null,
    send_status: str(pick(r, "send_status"), "nao_agendado"),
    send_attempts: numOrNull(pick(r, "send_attempts")),
    next_retry_at: (pick(r, "next_retry_at") as string) ?? null,
    scheduled_for: (pick(r, "scheduled_for") as string) ?? null,
    workflow_note: (pick(r, "workflow_note") as string) ?? null,
    teste: r.teste === true,
    verdict: (pick(r, "verdict") as string) ?? null,
    good_points: analise?.bom || ((pick(r, "good_points", "goodPoints") as string) ?? null),
    bad_points: analise?.ruim || ((pick(r, "bad_points", "badPoints") as string) ?? null),
    check_label: (pick(r, "check_label") as string) ?? null,
    check_url: (pick(r, "check_url") as string) ?? null,
    nota_motivo: (pick(r, "nota_motivo") as string) ?? null,
    rascunho:
      (pick(r, "rascunho") as string) ?? ((pick(r, "proposal_text") as string) ?? null),
    rascunho_em: (pick(r, "rascunho_em") as string) ?? null,
    conferencia_pedida_em: (pick(r, "conferencia_pedida_em") as string) ?? null,
    liberacao_em: (pick(r, "liberacao_em") as string) ?? null,
    created_at: str(pick(r, "created_at"), "") || undefined,
    updated_at: str(pick(r, "updated_at", "atualizado_em"), "") || undefined,
  };
}

function normTask(r: Row): DayTask {
  return {
    id: str(r.id),
    title: str(pick(r, "title", "titulo", "text", "texto")),
    done: Boolean(pick(r, "done", "feito", "completed")),
    date: str(pick(r, "date", "data"), "") || undefined,
    platform: str(pick(r, "platform", "plataforma"), ""),
    check_status: str(pick(r, "check_status"), ""),
    check_note: str(pick(r, "check_note"), ""),
  };
}

const KIND_ALIASES: Record<string, ActivityKind> = {
  prospectado: "prospectado",
  prospectados: "prospectado",
  prospect: "prospectado",
  abordagem: "prospectado",
  convite: "convite",
  convites: "convite",
  invite: "convite",
  resposta: "resposta",
  respostas: "resposta",
  reply: "resposta",
  aquecimento: "aquecimento",
  warmup: "aquecimento",
  proposta: "proposta",
  propostas: "proposta",
};

function normActivity(r: Row): ActivityLog {
  const rawKind = str(pick(r, "kind", "type", "tipo"), "outro").toLowerCase();
  return {
    id: str(r.id),
    date: str(pick(r, "date", "data", "created_at")).slice(0, 10),
    platform: str(pick(r, "platform", "plataforma"), "Outro"),
    kind: KIND_ALIASES[rawKind] ?? "outro",
    quantity: Number(pick(r, "quantity", "quantidade", "count", "qtd") ?? 1) || 0,
    note: (pick(r, "note", "nota", "obs") as string) ?? null,
  };
}

/** Serviço do modelo de resposta como veio do servidor; o que faltar fica vazio (vira colchete no texto). */
function lerServico(v: unknown): CamposDoServico {
  const r = (v ?? {}) as Row;
  const t = (x: unknown) => (typeof x === "string" ? x : "");
  return { servico: t(r.servico), entrega: t(r.entrega), pagamento: t(r.pagamento), proximoPasso: t(r.proximoPasso) };
}

function normDashboard(raw: unknown): DashboardData {
  const d = (raw ?? {}) as Row;
  const arr = (v: unknown) => (Array.isArray(v) ? (v as Row[]) : []);
  return {
    opportunities: arr(pick(d, "opportunities", "oportunidades")).map(normOpportunity),
    tasks: arr(pick(d, "tasks", "day_tasks", "tarefas")).map(normTask),
    activities: arr(pick(d, "activities", "activity_logs", "atividades")).map(normActivity),
    refreshedAt: str(pick(d, "refreshedAt", "refreshed_at", "atualizado_em"), "") || null,
    statusAsOf: str(pick(d, "statusAsOf"), "") || null,
    statusRunning: Boolean(pick(d, "statusRunning")),
    tema: pick(d, "tema") === "cinza" ? "cinza" : pick(d, "tema") === "claro" ? "claro" : null,
    config: (pick(d, "config") as PanelConfig | undefined) ?? CONFIG_PADRAO,
    modeloResposta: lerServico(pick(d, "modeloResposta")),
  };
}

/* ------------------------------------------------------------------ */
/* Métricas: tudo calculado das linhas                                 */
/* ------------------------------------------------------------------ */

export interface PlatformRow {
  platform: string;
  label: string;
  contatos: number;
  /** Respostas com teto nos contatos da plataforma (barra nunca passa de 100%). */
  respostas: number;
  /** Respostas acima dos contatos da plataforma, mostradas à parte. */
  semAbordagem: number;
}

export interface FreelaPlatformDetail {
  platform: string;
  aguardando: number;
  preparadas: number;
  enviadas: number;
  /** Convites/prospectados registrados na atividade (ex.: LinkedIn). */
  abordagens: number;
  respostas: number;
  ultimaNota: string | null;
  ultimaData: string | null;
}

export interface FreelaMetrics {
  awaiting: number;
  openValue: number;
  /** Propostas já enviadas em 99Freelas, Workana e LinkedIn (denominador da taxa). */
  sent: number;
  /** Respostas contadas na taxa (teto: propostas enviadas de cada plataforma). */
  replies: number;
  /** Todas as respostas registradas nos freelas, mesmo sem proposta enviada. */
  totalReplies: number;
  /** 0..100. null quando nenhuma proposta foi enviada ainda: sem percentual inventado. */
  rate: number | null;
  funnel: { stage: Stage; count: number }[];
  byPlatform: PlatformRow[];
  details: FreelaPlatformDetail[];
}

export interface InstagramProfile {
  platform: string;
  handle: string;
  papel: string;
  /** Novas no aquecimento hoje (meta da rotina: 10/dia/conta). */
  hojeNovas: number;
  hojeRespostas: number;
  respostas: number;
  conversas: number;
  tarefasHoje: number;
  tarefasFeitasHoje: number;
  ultimaNota: string | null;
  ultimaData: string | null;
}

export interface InstagramMetrics {
  hojeNovas: number;
  respostas: number;
  conversas: number;
  profiles: InstagramProfile[];
  history: { date: string; platform: string; novas: number; respostas: number; note: string | null }[];
}

interface PlatformAgg {
  sent: number;
  repliedPipeline: number;
  activityResponses: number;
  approaches: number;
  awaiting: number;
  prepared: number;
}

/**
 * Agregação por plataforma, uma fonte só por número (sem dupla contagem):
 *  - Propostas enviadas: só do pipeline (etapas SENT). Atividade do tipo
 *    "proposta" é só registro e fica fora, porque a mesma proposta já está
 *    no pipeline.
 *  - Respostas: maior fonte entre pipeline (respondeu/reunião/fechado) e
 *    atividade agregada, nunca a soma: a mesma resposta pode estar nos dois
 *    (ex.: o mesmo "quero" num story).
 *  - Abordagens: prospectados e convites da atividade agregada.
 */
function aggregate(data: DashboardData): Map<string, PlatformAgg> {
  const per = new Map<string, PlatformAgg>();
  const get = (platform: string) => {
    const cur = per.get(platform) ?? {
      sent: 0, repliedPipeline: 0, activityResponses: 0, approaches: 0, awaiting: 0, prepared: 0,
    };
    per.set(platform, cur);
    return cur;
  };
  for (const o of data.opportunities) {
    // Cartão de teste não conta em número nenhum.
    if (o.teste) continue;
    const v = get(o.platform);
    if (SENT.includes(o.stage)) v.sent += 1;
    if (REPLIED.includes(o.stage)) v.repliedPipeline += 1;
    if (o.stage === "aguardando_decisao") v.awaiting += 1;
    if (o.stage === "proposta_preparada") v.prepared += 1;
  }
  for (const a of data.activities) {
    const v = get(a.platform);
    if (a.kind === "prospectado" || a.kind === "convite" || a.kind === "aquecimento") v.approaches += a.quantity;
    if (a.kind === "resposta") v.activityResponses += a.quantity;
  }
  return per;
}

const respostasDe = (v: PlatformAgg) => Math.max(v.repliedPipeline, v.activityResponses);
const emptyAgg = (): PlatformAgg => ({
  sent: 0, repliedPipeline: 0, activityResponses: 0, approaches: 0, awaiting: 0, prepared: 0,
});

/**
 * Métricas da aba principal. A taxa de resposta é só dos freelas
 * (99Freelas, Workana e LinkedIn): respostas divididas por propostas
 * enviadas nessas plataformas. Instagram não entra em nenhum número daqui.
 * Sem proposta enviada, rate é null e a tela mostra o estado real
 * (0 respostas, nenhuma proposta enviada ainda), sem percentual inventado.
 * Convites do LinkedIn aparecem no detalhe por plataforma, fora da taxa.
 */
export function computeFreelaMetrics(data: DashboardData): FreelaMetrics {
  const opps = data.opportunities.filter((o) => !isInstagram(o.platform) && !o.teste);
  const per = aggregate(data);

  let sent = 0;
  let replies = 0;
  let totalReplies = 0;
  for (const platform of FREELA_PLATFORMS) {
    const v = per.get(platform) ?? emptyAgg();
    sent += v.sent;
    totalReplies += respostasDe(v);
    replies += Math.min(respostasDe(v), v.sent);
  }
  const rate = sent > 0 ? Math.min(100, Math.round((replies / sent) * 100)) : null;

  const chartPlatforms = [
    ...FREELA_PLATFORMS,
    ...[...per.keys()].filter((p) => !isInstagram(p) && !isFreelaRate(p)),
  ];
  const byPlatform = chartPlatforms.map((platform) => {
    const v = per.get(platform) ?? emptyAgg();
    const contatos = v.approaches + v.sent;
    const total = respostasDe(v);
    const respostas = Math.min(total, contatos);
    return {
      platform,
      label: rotuloCurto(platform),
      contatos,
      respostas,
      semAbordagem: total - respostas,
    };
  });

  const details = FREELA_PLATFORMS.map((platform) => {
    const v = per.get(platform) ?? emptyAgg();
    const last = data.activities
      .filter((a) => a.platform === platform && a.note)
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    return {
      platform,
      aguardando: v.awaiting,
      preparadas: v.prepared,
      enviadas: v.sent,
      abordagens: v.approaches,
      respostas: respostasDe(v),
      ultimaNota: last?.note ?? null,
      ultimaData: last?.date ?? null,
    };
  });

  return {
    awaiting: opps.filter((o) => o.stage === "aguardando_decisao").length,
    openValue: opps.filter((o) => OPEN.includes(o.stage)).reduce((s, o) => s + (o.value ?? 0), 0),
    sent,
    replies,
    totalReplies,
    rate,
    funnel: STAGES.map((stage) => ({ stage, count: opps.filter((o) => o.stage === stage).length })),
    byPlatform,
    details,
  };
}

const INSTAGRAM_PAPEL: Record<string, string> = {
  "Instagram empresa": "Conta da empresa",
  "Instagram pessoal": "Conta pessoal",
};

/**
 * Métricas da aba Instagram: aquecimento, respostas e conversas dos dois
 * perfis, separadas da taxa dos freelas. Aquecimento é volume (10 novas
 * por dia em cada conta); resposta é conversa. Sem percentual misturando
 * os dois: a resposta ao story não veio necessariamente do aquecimento.
 */
export function computeInstagramMetrics(data: DashboardData, today: string): InstagramMetrics {
  const per = aggregate(data);
  const profiles = INSTAGRAM_PLATFORMS.map((platform) => {
    const v = per.get(platform) ?? emptyAgg();
    const hoje = data.activities.filter((a) => a.platform === platform && a.date === today);
    const tarefas = data.tasks.filter((t) => t.platform === platform && t.date === today);
    const last = data.activities
      .filter((a) => a.platform === platform && a.note)
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    return {
      platform,
      handle: arrobaDaVaga(platform, data.config),
      papel: INSTAGRAM_PAPEL[platform] ?? "",
      hojeNovas: hoje
        .filter((a) => a.kind === "prospectado" || a.kind === "convite" || a.kind === "aquecimento")
        .reduce((s, a) => s + a.quantity, 0),
      hojeRespostas: hoje.filter((a) => a.kind === "resposta").reduce((s, a) => s + a.quantity, 0),
      respostas: respostasDe(v),
      conversas: data.opportunities.filter(
        (o) => o.platform === platform && OPEN.includes(o.stage) && o.stage !== "aguardando_decisao",
      ).length,
      tarefasHoje: tarefas.length,
      tarefasFeitasHoje: tarefas.filter((t) => t.done).length,
      ultimaNota: last?.note ?? null,
      ultimaData: last?.date ?? null,
    };
  });

  const grouped = new Map<string, InstagramMetrics["history"][number]>();
  for (const a of data.activities.filter((x) => isInstagram(x.platform))) {
    const key = `${a.date}|${a.platform}`;
    const cur = grouped.get(key) ?? { date: a.date, platform: a.platform, novas: 0, respostas: 0, note: null };
    if (a.kind === "prospectado" || a.kind === "convite" || a.kind === "aquecimento") cur.novas += a.quantity;
    if (a.kind === "resposta") cur.respostas += a.quantity;
    if (a.note && !cur.note) cur.note = a.note;
    grouped.set(key, cur);
  }

  return {
    hojeNovas: profiles.reduce((s, p) => s + p.hojeNovas, 0),
    respostas: profiles.reduce((s, p) => s + p.respostas, 0),
    conversas: profiles.reduce((s, p) => s + p.conversas, 0),
    profiles,
    history: [...grouped.values()].sort((a, b) => b.date.localeCompare(a.date)),
  };
}

/* ------------------------------------------------------------------ */
/* Formatação                                                          */
/* ------------------------------------------------------------------ */

const brl = (n: number) =>
  n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });

const todayISO = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

const longDate = () =>
  new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });

const timeOf = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : null;

/** "Atualizado às 18:42" hoje; de outro dia, "Atualizado em 12/12 às 21:03". */
const updatedLabel = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const hora = timeOf(iso);
  const hoje = new Date();
  const mesmoDia =
    d.getFullYear() === hoje.getFullYear() &&
    d.getMonth() === hoje.getMonth() &&
    d.getDate() === hoje.getDate();
  if (mesmoDia) return `Atualizado às ${hora}`;
  const dia = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  return `Atualizado em ${dia} às ${hora}`;
};

/** "2026-12-13" -> "13/12/2026". Número sempre com a data dele. */
const shortDate = (iso: string | null) => {
  if (!iso) return null;
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
};

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */

const EMPTY: DashboardData = { opportunities: [], tasks: [], activities: [], refreshedAt: null, config: CONFIG_PADRAO };

/**
 * Tema escolhido pela pessoa: claro/branco ou escuro/cinza (nunca preto).
 * A escolha mora no servidor (ação setTema, lida no getDashboard) e o
 * localStorage é só um atalho para abrir já no tema certo, sem piscar.
 * Antes ela vivia só no localStorage: quando a casca recarregava o painel
 * sem essa memória (outro aparelho, origem nova a cada publicação), o
 * painel voltava para claro sozinho, sem a pessoa alterar nada.
 * Agora quem manda é o servidor.
 */
type Tema = "claro" | "cinza";
const TEMA_KEY = "modo-proativo-tema";

/** Escolha guardada neste aparelho; null = nenhuma (não é "claro"). */
function temaSalvo(): Tema | null {
  try {
    const v = window.localStorage.getItem(TEMA_KEY);
    return v === "cinza" || v === "claro" ? v : null;
  } catch {
    return null;
  }
}

function guardarTemaLocal(tema: Tema) {
  try {
    window.localStorage.setItem(TEMA_KEY, tema);
  } catch {
    // Sem armazenamento local, vale o tema guardado no servidor.
  }
}

export default function App() {
  const [data, setData] = useState<DashboardData>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tema, setTema] = useState<Tema>(() => temaSalvo() ?? "claro");
  // Troca feita nesta sessão ainda não confirmada pelo servidor: uma
  // releitura do painel (a cada 30s) não pode desfazê-la com valor velho.
  const temaPendente = useRef<{ tema: Tema; confirmado: boolean } | null>(null);
  const [aba, setAba] = useState<"freelas" | "instagram">("freelas");
  const [novosIds, setNovosIds] = useState<string[]>([]);
  // Filtro da pipeline: fica logo no topo da lista única de
  // propostas; a lateral (Aprovar/Pendentes/Pipeline) só troca este filtro.
  const [filtro, setFiltro] = useState<FiltroPipeline>("aprovacao");

  /** Troca de aba/filtro e rola até a seção pedida (lateral e abas do topo). */
  const navegar = useCallback(
    (novaAba: "freelas" | "instagram", secao?: string, novoFiltro?: FiltroPipeline) => {
      setAba(novaAba);
      if (novoFiltro) setFiltro(novoFiltro);
    if (secao) {
      requestAnimationFrame(() => {
        document.getElementById(secao)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      } else {
        requestAnimationFrame(() => window.scrollTo({ top: 0 }));
      }
    },
    [],
  );

  const trocarTema = useCallback((novo: Tema) => {
    setTema(novo);
    guardarTemaLocal(novo);
    temaPendente.current = { tema: novo, confirmado: false };
    // Grava no servidor: é isso que faz a escolha ficar, em qualquer
    // aparelho e depois de qualquer recarregamento.
    api
      .setTema({ tema: novo })
      .then(() => {
        if (temaPendente.current?.tema === novo) {
          temaPendente.current.confirmado = true;
        }
      })
      .catch(() => {
        setError(
          "Troquei o tema aqui, mas não consegui guardar a escolha. Se ele voltar ao recarregar, troca de novo.",
        );
      });
  }, []);

  const load = useCallback(async () => {
    try {
      // Painel novo nasce zerado: nada de
      // semear pipeline de outra pessoa num painel vazio.
      const d = normDashboard(await callAction("getDashboard"));
      setData(d);
      // Tema: quem manda é o guardado no servidor. Sem escolha lá ainda,
      // a que este aparelho já tinha sobe para o servidor uma vez, para
      // não se perder. Troca feita agora nesta sessão nunca é desfeita
      // por uma leitura com o valor anterior.
      const pendente = temaPendente.current;
      if (d.tema) {
        if (!pendente || pendente.confirmado || pendente.tema === d.tema) {
          setTema(d.tema);
          guardarTemaLocal(d.tema);
        }
      } else if (!pendente) {
        const local = temaSalvo();
        if (local) {
          temaPendente.current = { tema: local, confirmado: false };
          api
            .setTema({ tema: local })
            .then(() => {
              if (temaPendente.current?.tema === local) {
                temaPendente.current.confirmado = true;
              }
            })
            .catch(() => undefined);
        }
      }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não consegui carregar o painel.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Painel proativo: aberto, ele se relê sozinho a cada 30s,
  // projeto novo que a conferência de 5 min gravou aparece sem recarregar
  // e sem conversa no chat. Ao abrir, se a última conferência tem mais de
  // 6 minutos, dispara uma na hora em segundo plano.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 30000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (loading) return;
    const asOf = data.statusAsOf ? new Date(data.statusAsOf).getTime() : 0;
    if (!data.statusRunning && Date.now() - asOf > 6 * 60 * 1000) {
      void api.refreshDashboard({}).catch(() => undefined);
    }
    // Só na abertura: depois quem manda é a conferência de 5 em 5 minutos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  // Aviso de proposta nova dentro do próprio painel: aguardando decisão
  // que ainda não foi visto neste aparelho ganha selo "Novo" e faixa no topo.
  useEffect(() => {
    if (loading) return;
    const aguardando = data.opportunities
      .filter((o) => o.stage === "aguardando_decisao" && !isInstagram(o.platform) && !o.teste)
      .map((o) => o.id);
    try {
      const raw = window.localStorage.getItem("modo-proativo-vistos");
      if (raw === null) {
        window.localStorage.setItem("modo-proativo-vistos", JSON.stringify(aguardando));
        setNovosIds([]);
        return;
      }
      const vistos = new Set(JSON.parse(raw) as string[]);
      setNovosIds(aguardando.filter((id) => !vistos.has(id)));
    } catch {
      setNovosIds([]);
    }
  }, [data.opportunities, loading]);

  const marcarVistos = useCallback(() => {
    try {
      const aguardando = data.opportunities
        .filter((o) => o.stage === "aguardando_decisao" && !isInstagram(o.platform) && !o.teste)
        .map((o) => o.id);
      window.localStorage.setItem("modo-proativo-vistos", JSON.stringify(aguardando));
    } catch {
      // Sem armazenamento local, o aviso vale só nesta sessão.
    }
    setNovosIds([]);
  }, [data.opportunities]);

  /** Roda uma ação e relê o painel. `key` trava só o botão clicado. */
  const run = useCallback(
    async (key: string, name: ActionName, args: Record<string, unknown> = {}): Promise<boolean> => {
      setBusy(key);
      try {
        await callAction(name, args);
        await load();
        return true;
      } catch (e) {
        // Falhou: quem chamou NÃO fecha o formulário nem apaga o texto.
        setError(e instanceof Error ? e.message : "A ação falhou. Tente de novo.");
        return false;
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const refresh = useCallback(async () => {
    // refreshDashboard relê o estado real e grava (via saveRefresh, com merge) só o que
    // tiver evidência. Nunca envia proposta nem mensagem.
    setRefreshing(true);
    try {
      await callAction("refreshDashboard");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "A atualização falhou.");
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  lembrarConfigDaTela(data.config);
  const freela = useMemo(() => computeFreelaMetrics(data), [data]);
  const instagram = useMemo(() => computeInstagramMetrics(data, todayISO()), [data]);
  // Contagens do topo e da lateral: cartão de teste não conta.
  const awaiting = data.opportunities.filter(
    (o) => o.stage === "aguardando_decisao" && !isInstagram(o.platform) && !o.teste,
  );
  const pendentesEnvio = data.opportunities.filter(
    (o) => o.stage === "proposta_preparada" && !isInstagram(o.platform) && !o.teste,
  );
  const mainOpportunities = data.opportunities.filter((o) => !isInstagram(o.platform));
  const mainTasks = data.tasks.filter((t) => !isInstagram(t.platform));
  const instagramTasks = data.tasks.filter((t) => isInstagram(t.platform));
  const instagramOpportunities = data.opportunities.filter((o) => isInstagram(o.platform));

  return (
    <ServicoDaTela.Provider value={data.modeloResposta ?? SERVICO_VAZIO}>
    <div className="app" data-tema={tema}>
      <SafeAreaTopScrim backgroundColor={tema === "cinza" ? "#2C2C2E" : "#F5F5F7"} />
      <Lateral awaiting={awaiting.length} pendentes={pendentesEnvio.length} instagramRespostas={instagram.respostas} aba={aba} navegar={navegar} config={data.config ?? CONFIG_PADRAO} statusAsOf={data.statusAsOf} />

      <main className="principal" id="topo">
        <Header
          refreshing={refreshing}
          onRefresh={refresh}
          refreshedAt={data.refreshedAt}
          tema={tema}
          onTema={trocarTema}
          aba={aba}
        />

        <div className="abas" role="tablist" aria-label="Área do painel">
          <button
            type="button"
            role="tab"
            aria-selected={aba === "freelas"}
            onClick={() => navegar("freelas")}
          >
            Freelas
            <span className="abas-nota">99Freelas · Workana · LinkedIn</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={aba === "instagram"}
            onClick={() => navegar("instagram")}
          >
            Instagram
            <span className="abas-nota">{(data.config ?? CONFIG_PADRAO).instagramEmpresa || "empresa"} · {(data.config ?? CONFIG_PADRAO).instagramPessoal || "pessoal"}</span>
          </button>
        </div>

        {novosIds.length > 0 && aba === "freelas" && (
          <div role="status" className="aviso" style={{ borderColor: "var(--azul-texto)", color: "var(--texto)" }}>
            <span>
              <strong>
                {novosIds.length} {novosIds.length === 1 ? "proposta nova" : "propostas novas"}
              </strong>{" "}
              entrou no painel, na lista única de propostas esperando tua aprovação, com a nota ao lado de cada uma.
            </span>
            <button
              className="btn btn-primario btn-pequeno"
              onClick={() => {
                marcarVistos();
                navegar("freelas", "t-propostas", "aprovacao");
              }}
            >
              Ver agora
            </button>
          </div>
        )}

        {(() => {
          const n = contarPotencial(data.opportunities.filter((o) => !isInstagram(o.platform)));
          return n > 0 && aba === "freelas" ? (
            <div role="status" className="aviso" style={{ borderColor: "var(--verde)", color: "var(--texto)" }}>
              <span>
                <strong>
                  {n} {n === 1 ? "projeto com potencial" : "projetos com potencial"}
                </strong>{" "}
                (nota {NOTA_POTENCIAL} ou mais) {n === 1 ? "está" : "estão"} em Aguardando decisão. Nada sai sem você aprovar.
              </span>
              <button className="btn btn-primario btn-pequeno" onClick={() => navegar("freelas", "t-propostas", "aprovacao")}>
                Ver agora
              </button>
            </div>
          ) : null;
        })()}

        {error && (
          <div role="alert" className="aviso">
            <span>{error}</span>
            <button className="btn btn-discreto btn-pequeno" onClick={() => setError(null)}>
              Fechar
            </button>
          </div>
        )}

        {loading ? (
          <Skeleton />
        ) : aba === "freelas" ? (
          <>
            <Scoreboard m={freela} esperando={awaiting.length} pendentes={pendentesEnvio.length} />
            {data.opportunities.length === 0 && data.tasks.length === 0 && data.activities.length === 0 && (
              <div className="aviso" role="status" style={{ borderColor: "var(--azul-texto)", color: "var(--texto)" }}>
                <span>
                  <strong>Painel novo, zerado.</strong> Confere teu nome, teus @ e teu fuso em
                  Configuração aqui do lado. Projeto novo entra pela conferência automática ou
                  pelo botão Nova oportunidade, já com nota, motivo e rascunho quando valer a pena.
                </span>
              </div>
            )}
            <div className="grade">
              <div className="coluna">
                <Propostas
                  items={mainOpportunities}
                  filtro={filtro}
                  setFiltro={setFiltro}
                  novosIds={novosIds}
                  busy={busy}
                  run={run}
                />
              </div>
              <div className="coluna">
                <Tasks tasks={mainTasks} busy={busy} run={run} platformOptions={[...FREELA_PLATFORMS]} />
                <FunnelAndPlatforms m={freela} tema={tema} statusAsOf={data.statusAsOf} />
                <Configuracao config={data.config ?? CONFIG_PADRAO} onSaved={load} />
                <ServicoDoModelo servico={data.modeloResposta ?? SERVICO_VAZIO} onSaved={load} />
                <CartaoDeTeste busy={busy} run={run} />
                <ActivityForm
                  activities={data.activities.filter((a) => !isInstagram(a.platform))}
                  busy={busy}
                  run={run}
                  platforms={MAIN_PLATFORMS}
                  kinds={["prospectado", "convite", "resposta", "proposta", "outro"]}
                />
              </div>
            </div>
          </>
        ) : (
          <InstagramTab
            config={data.config ?? CONFIG_PADRAO}
            m={instagram}
            opportunities={instagramOpportunities}
            tasks={instagramTasks}
            activities={data.activities.filter((a) => isInstagram(a.platform))}
            busy={busy}
            run={run}
          />
        )}
      </main>
    </div>
    </ServicoDaTela.Provider>
  );
}

/* ------------------------------------------------------------------ */
/* Seções                                                              */
/* ------------------------------------------------------------------ */

type RunFn = (key: string, name: ActionName, args?: Record<string, unknown>) => Promise<boolean>;

const ICON = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };

/** Última conferência automática, sem promessa: mostra o que houve. */
function conferenciaLabel(statusAsOf: string | null | undefined): string {
  if (!statusAsOf) return "Conferência automática ainda não rodou aqui";
  const ms = Date.now() - new Date(statusAsOf).getTime();
  if (Number.isNaN(ms)) return "Conferência automática ainda não rodou aqui";
  if (ms < 15 * 60 * 1000) return `Conferiu sozinho em ${dataHora(statusAsOf)}`;
  return `Última conferência em ${dataHora(statusAsOf)}. Aperta Atualizar`;
}

function Lateral({
  awaiting,
  pendentes,
  instagramRespostas,
  aba,
  navegar,
  config,
  statusAsOf,
}: {
  awaiting: number;
  pendentes: number;
  instagramRespostas: number;
  aba: "freelas" | "instagram";
  navegar: (aba: "freelas" | "instagram", secao?: string, filtro?: FiltroPipeline) => void;
  config: PanelConfig;
  statusAsOf: string | null | undefined;
}) {
  const links: {
    aba: "freelas" | "instagram";
    secao?: string;
    filtro?: FiltroPipeline;
    label: string;
    icon: React.ReactNode;
    count?: number;
  }[] = [
    { aba: "freelas", label: "Hoje", icon: <svg {...ICON}><path d="M3 11l9-7 9 7" /><path d="M5 10v10h14V10" /></svg> },
    { aba: "freelas", secao: "t-propostas", filtro: "aprovacao", label: "Aprovar", count: awaiting, icon: <svg {...ICON}><circle cx="12" cy="12" r="9" /><path d="M8 12l3 3 5-6" /></svg> },
    { aba: "freelas", secao: "t-propostas", filtro: "pendentes", label: "Pendentes", count: pendentes, icon: <svg {...ICON}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 3" /></svg> },
    { aba: "freelas", secao: "t-hoje", label: "Tarefas", icon: <svg {...ICON}><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 12h8M8 8h8M8 16h5" /></svg> },
    { aba: "freelas", secao: "t-funil", label: "Funil", icon: <svg {...ICON}><path d="M4 5h16l-6 7v6l-4 2v-8z" /></svg> },
    { aba: "freelas", secao: "t-propostas", filtro: "todas", label: "Pipeline", icon: <svg {...ICON}><path d="M4 6h16M4 12h16M4 18h10" /></svg> },
    { aba: "freelas", secao: "t-atividade", label: "Registro", icon: <svg {...ICON}><path d="M12 5v14M5 12h14" /></svg> },
    {
      aba: "instagram",
      label: "Instagram",
      count: instagramRespostas,
      icon: (
        <svg {...ICON}>
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <path d="M17.2 6.8h.01" />
        </svg>
      ),
    },
  ];
  return (
    <aside className="lateral" aria-label="Barra lateral: passe o cursor para abrir">
      {/* Recolhida no computador: fica só a
          faixa de ícones com a logo e abre por cima do conteúdo quando o
          cursor passa nela (ou pelo teclado, com foco dentro dela).
          No celular ela vira a barra do topo, sempre visível. */}
      <div className="lateral-conteudo">
        <div className="marca">
          <span className="marca-nome">Modo Proativo</span>
        </div>
        <nav aria-label="Seções">
          <ul className="menu">
            {links.map((l) => {
              const atual = l.aba === aba && (l.label === "Hoje" || l.label === "Instagram");
              return (
                <li key={l.label}>
                  <a
                    href={l.secao ? `#${l.secao}` : "#topo"}
                    aria-label={l.count !== undefined ? `${l.label} (${l.count})` : l.label}
                    aria-current={atual ? "page" : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      navegar(l.aba, l.secao, l.filtro);
                      // Clique de mouse solta o foco: sem isso o
                      // :focus-within segura a barra aberta depois que o
                      // cursor sai. Teclado (detail 0) mantém o foco.
                      if (e.detail !== 0) e.currentTarget.blur();
                    }}
                  >
                    {l.icon}
                    <span className="menu-rotulo">{l.label}</span>
                    {l.count !== undefined && <span className="contagem num">{l.count}</span>}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="conta">
          <strong>{config.nome}</strong>
          {conferenciaLabel(statusAsOf)}
        </div>
      </div>
    </aside>
  );
}

function Bloco({ title, aside, children, id }: { title: string; aside?: React.ReactNode; children: React.ReactNode; id: string }) {
  return (
    <section className="bloco" id={id} aria-labelledby={`${id}-h`}>
      <div className="bloco-cabeca">
        <h2 id={`${id}-h`}>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Header({ refreshing, onRefresh, refreshedAt, tema, onTema, aba }: { refreshing: boolean; onRefresh: () => void; refreshedAt: string | null; tema: Tema; onTema: (t: Tema) => void; aba: "freelas" | "instagram" }) {
  const atualizado = updatedLabel(refreshedAt);
  return (
    <header className="topo">
      <div>
        <h1>{aba === "instagram" ? "Instagram: aquecimento e respostas" : "O que precisa de você hoje"}</h1>
        <p className="sub num">
          {longDate()}
          {atualizado && <> · {atualizado}</>}
          {aba === "instagram" && <> · Fora da taxa dos freelas</>}
        </p>
      </div>
      <div className="topo-acoes">
        <div className="tema-controle" role="group" aria-label="Tema">
          <button type="button" aria-pressed={tema === "claro"} onClick={() => onTema("claro")}>
            <svg {...ICON}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
            Claro
          </button>
          <button type="button" aria-pressed={tema === "cinza"} onClick={() => onTema("cinza")}>
            <svg {...ICON}><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
            Cinza
          </button>
        </div>
        <button className="btn btn-primario" onClick={onRefresh} disabled={refreshing} aria-busy={refreshing}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className={refreshing ? "girando" : ""}>
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <path d="M21 3v6h-6" />
        </svg>
          {refreshing ? "Atualizando" : "Atualizar"}
        </button>
      </div>
    </header>
  );
}

function Scoreboard({
  m,
  esperando,
  pendentes,
}: {
  m: FreelaMetrics;
  esperando: number;
  pendentes: number;
}) {
  const rateTitle =
    "Só das plataformas de freela (99Freelas, Workana e LinkedIn): respostas divididas " +
    "por propostas enviadas. Instagram fica na aba própria e não entra aqui. " +
    "Convites do LinkedIn aparecem no detalhe por plataforma.";
  return (
    <section aria-label="Placar dos freelas" className="numeros">
      <div className="numero">
        <p className="rotulo">Esperando aprovação</p>
        <p className="valor">{esperando}</p>
        <p className="nota">todas numa lista só, nota ao lado de cada uma</p>
      </div>
      <div className="numero">
        <p className="rotulo">Pendentes de envio</p>
        <p className="valor">{pendentes}</p>
        <p className="nota">aprovadas que ainda não saíram, com o porquê na aba Pendentes</p>
      </div>
      <div className="numero">
        <p className="rotulo">Pipeline aberto</p>
        <p className="valor">{brl(m.openValue)}</p>
        <p className="nota">soma do que está em aberto</p>
      </div>
      <div className="numero" title={rateTitle}>
        <p className="rotulo">Taxa de resposta · freelas</p>
        <p className="valor">{m.rate === null ? "sem dado" : `${m.rate}%`}</p>
        <p className="nota">
          {m.rate === null ? (
            <>
              {m.totalReplies} {m.totalReplies === 1 ? "resposta" : "respostas"} · nenhuma proposta
              enviada ainda
            </>
          ) : (
            <>
              {m.replies} de {m.sent} {m.sent === 1 ? "proposta enviada" : "propostas enviadas"}
              {m.totalReplies > m.replies && <> · +{m.totalReplies - m.replies} sem proposta</>}
            </>
          )}
        </p>
      </div>
    </section>
  );
}

function InfoIcon() {
  return (
    <svg {...ICON}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </svg>
  );
}

/**
 * Situação da proposta em uma frase só (depois do
 * cartão da loja: "não sei se a proposta foi enviada se não foi").
 * Antes o cartão misturava etapa, status do envio e botão com o mesmo
 * texto ("Proposta enviada" era status e botão ao mesmo tempo), mais uma
 * nota técnica longa. Agora é um aviso grande no topo do cartão dizendo
 * se já saiu ou ainda não, e o que acontece em seguida. Etapa e status
 * do envio viram essa frase única; se os dois discordarem no registro,
 * vale o que confirma o envio.
 */
interface Situacao {
  titulo: string;
  sub: string;
  classe: string;
  enviada: boolean;
}

function situacaoDe(o: Opportunity): Situacao {
  const send = o.send_status ?? "nao_agendado";
  const quando = scheduledLabelCurto(o.scheduled_for);
  if (o.stage === "descartado") {
    return send === "enviado"
      ? { titulo: "Foi enviada, depois descartada", sub: "", classe: "veredito-neutro", enviada: true }
      : { titulo: "Descartada, não foi enviada", sub: "", classe: "veredito-neutro", enviada: false };
  }
  if (o.stage === "fechado") {
    return { titulo: "Foi enviada e fechou", sub: "", classe: "veredito-ok", enviada: true };
  }
  if (o.stage === "reuniao") {
    return { titulo: "Foi enviada e virou reunião", sub: "", classe: "veredito-ok", enviada: true };
  }
  if (o.stage === "respondeu") {
    return { titulo: "Foi enviada e responderam", sub: "", classe: "veredito-ok", enviada: true };
  }
  if (o.stage === "sem_resposta") {
    return { titulo: "Foi enviada, ainda sem resposta", sub: "", classe: "veredito-espera", enviada: true };
  }
  if (o.stage === "proposta_enviada" || send === "enviado") {
    return { titulo: "Foi enviada", sub: "· esperando resposta", classe: "veredito-ok", enviada: true };
  }
  if (send === "enviando") {
    return { titulo: "Enviando agora…", sub: "· pela nuvem", classe: "veredito-espera", enviada: false };
  }
  if (send === "agendado") {
    return {
      titulo: "Ainda não foi enviada",
      sub: quando ? `· agendada para ${quando}` : "· agenda de novo pra garantir",
      classe: "veredito-espera",
      enviada: false,
    };
  }
  if (send === "preparando") {
    // Texto já pronto com horário marcado é envio agendado, mesmo que o
    // registro ainda diga "preparando": o servidor destrava na próxima
    // conferência e a tela já mostra a verdade.
    if (o.proposal_text && quando) {
      return { titulo: "Ainda não foi enviada", sub: `· agendada para ${quando}`, classe: "veredito-espera", enviada: false };
    }
    return quando
      ? { titulo: "Preparando proposta…", sub: `· agendada para ${quando}`, classe: "veredito-espera", enviada: false }
      : { titulo: "Preparando proposta…", sub: "", classe: "veredito-espera", enviada: false };
  }
  if (send === "aguardando_nuvem" || send === "aguardando_chrome") {
    // Fila da nuvem: não precisa clique nem máquina
    // aberta; o painel tenta de novo sozinho.
    const retry = o.next_retry_at ? new Date(o.next_retry_at) : null;
    const hora =
      retry && !Number.isNaN(retry.getTime())
        ? retry.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
        : null;
    return {
      titulo: "Ainda não foi enviada",
      sub: hora
        ? `· na fila da nuvem, tento de novo sozinho às ${hora}`
        : "· na fila da nuvem, tento de novo sozinho em poucos minutos",
      classe: "veredito-espera",
      enviada: false,
    };
  }
  if (send === "erro") {
    const combinado = horarioCombinado(o);
    return {
      titulo: "Ainda não foi enviada",
      sub: combinado
        ? `· clica em Agendar envio pra ${scheduledLabelCurto(combinado)}`
        : "· clica em Enviar agora ou agenda aqui embaixo",
      classe: "veredito-alerta",
      enviada: false,
    };
  }
  if (o.stage === "proposta_preparada") {
    const combinado = horarioCombinado(o);
    return combinado
      ? {
          titulo: "Ainda não foi enviada",
          sub: `· horário combinado ${scheduledLabelCurto(combinado)}, clica em Agendar envio`,
          classe: "veredito-espera",
          enviada: false,
        }
      : { titulo: "Ainda não foi enviada", sub: "· envia agora ou agenda aqui embaixo", classe: "veredito-alerta", enviada: false };
  }
  return { titulo: "Ainda não foi enviada", sub: "· esperando tua decisão", classe: "veredito-neutro", enviada: false };
}

/**
 * Aviso curto da situação, uma linha logo abaixo do título do cartão
 * (o aviso grande ocupava o cartão inteiro).
 * Ex.: "Ainda não foi enviada · agendada para 14/12 às 19h50".
 */
function SituacaoBanner({ o }: { o: Opportunity }) {
  const s = situacaoDe(o);
  return (
    <div className={`veredito situacao ${s.classe}`} role="status">
      <strong>{s.titulo}</strong>
      {s.sub && <span>{s.sub}</span>}
    </div>
  );
}

/**
 * Botão de avançar etapa com verbo, nunca com nome de status: antes o
 * botão dizia "Proposta enviada →" e parecia que já tinha sido enviada.
 */
const NEXT_LABEL: Partial<Record<Stage, string>> = {
  proposta_preparada: "Marcar como enviada",
  proposta_enviada: "Marcar que respondeu",
  respondeu: "Marcar que virou reunião",
  reuniao: "Marcar como fechado",
};

/** "14/12 às 19h50": formato curto do aviso de situação. */
function scheduledLabelCurto(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return iso;
  return `${m[3]}/${m[2]} às ${m[4]}h${m[5]}`;
}

/**
 * Horário de envio já combinado e registrado no cartão, quando existe:
 * primeiro o scheduled_for gravado; senão o que está escrito no próximo
 * passo/explicação ("Envio agendado para 15/12/2026 às 13h50"). Sem isso
 * o campo de agendar sugeria 09:00 e a pessoa podia marcar antes da
 * liberação do projeto confiando no campo.
 */
function horarioCombinado(o: Opportunity): string | null {
  if (o.scheduled_for && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(o.scheduled_for)) {
    return o.scheduled_for.slice(0, 16);
  }
  const texto = `${o.next_step ?? ""} ${o.muse_note ?? ""} ${o.workflow_note ?? ""}`;
  const m = texto.match(
    /(?:agendad[oa] para|enviada em|envio em|agendamento para|enviar em)\s*(\d{2})\/(\d{2})\/(\d{4})\s*às\s*(\d{1,2})[h:](\d{2})/i,
  );
  if (!m) return null;
  const [, dd, mm, yyyy, hh, min] = m;
  return `${yyyy}-${mm}-${dd}T${(hh ?? "09").padStart(2, "0")}:${min}`;
}

/**
 * Liberação real ainda no futuro, gravada no cartão depois de conferir
 * na plataforma. Comparação em texto "AAAA-MM-DDTHH:MM" no relógio de
 * quem está vendo o painel (no fuso configurado no painel).
 */
function liberacaoFutura(o: Opportunity): string | null {
  if (!o.liberacao_em || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(o.liberacao_em)) return null;
  const agora = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const agoraISO = `${agora.getFullYear()}-${pad(agora.getMonth() + 1)}-${pad(agora.getDate())}T${pad(agora.getHours())}:${pad(agora.getMinutes())}`;
  return o.liberacao_em.slice(0, 16) > agoraISO ? o.liberacao_em.slice(0, 16) : null;
}

/**
 * Padrão do campo de agendar: só horário real.
 * Primeiro o envio já agendado no cartão; senão a liberação real futura.
 * Sem nenhum dos dois, o campo vem vazio pra pessoa escolher; o padrão
 * antigo "amanhã às 09:00" (ou due_date às 09:00) não era liberação
 * nenhuma e fazia parecer que aquele era o horário certo.
 */
function defaultSchedule(o: Opportunity): string {
  if (o.scheduled_for && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(o.scheduled_for)) {
    return o.scheduled_for.slice(0, 16);
  }
  return liberacaoFutura(o) ?? "";
}

/** Cartão marcado pra conferir: fica em destaque até decidir. */
function emDestaque(o: Opportunity): boolean {
  return Boolean(o.conferencia_pedida_em) || o.analysis_status === "analisando";
}

/**
 * Análise em linguagem simples: o cartão abre com
 * o veredito em palavras do dia a dia ("Vale a pena", "Não aprova ainda",
 * "Não vale a pena"), depois o porquê em frases curtas, quanto cobrar e o
 * que fazer agora. Faltando conferir algo, o botão leva direto pra rota
 * (link exato), nunca um "confira isso" solto. Cartão antigo, sem
 * veredito gravado, é traduzido do texto que já tem, sem mexer no dado.
 */
type Veredito = "propor" | "conferir_antes" | "nao_propor";

function vereditoDe(o: Opportunity): Veredito | null {
  if (o.verdict === "propor" || o.verdict === "conferir_antes" || o.verdict === "nao_propor") {
    return o.verdict;
  }
  const texto = `${o.muse_note ?? ""} ${o.next_step ?? ""}`.toLowerCase();
  if (/link errado|abre outro projeto|não propor agora|nao propor agora|falta conferir|conferir o link|confirmar .*antes de/.test(texto)) {
    return "conferir_antes";
  }
  if (/recomenda(ção)? de pular|não vale a pena|nao vale a pena|deixar de lado/.test(texto)) {
    return "nao_propor";
  }
  if (o.score != null && o.score >= 5) return "propor";
  if (o.score != null && o.score <= 4) return "nao_propor";
  return null;
}

const VEREDITO_TEXTO: Record<Veredito, { titulo: string; sub: string; classe: string }> = {
  propor: {
    titulo: "Vale a pena propor",
    sub: "Se aprovar, envio agora se já liberou; se ainda não, agendo pra liberação e envio sozinho.",
    classe: "veredito-ok",
  },
  conferir_antes: {
    titulo: "Não aprova ainda",
    sub: "Falta conferir uma coisa antes. Confere tu ou pede pra eu conferir.",
    classe: "veredito-alerta",
  },
  nao_propor: {
    titulo: "Não vale a pena",
    sub: "Minha recomendação é pular este. Se quiser mesmo assim, dá pra aprovar aqui embaixo.",
    classe: "veredito-nao",
  },
};

/**
 * Lista única de propostas: acabou a
 * separação "Lista do dia" x "Fora da lista do dia". Todas as propostas
 * ficam numa lista só, com a nota ao lado de cada cartão, e a pipeline
 * (filtro de etapa) fica logo no topo pra ele escolher o que ver:
 * esperando aprovação (todas, qualquer nota), esperando análise,
 * pendentes de envio (com o porquê), enviadas, responderam etc.
 */
type FiltroPipeline =
  | "aprovacao"
  | "analise"
  | "pendentes"
  | "enviadas"
  | "responderam"
  | "reuniao"
  | "fechadas"
  | "sem_resposta"
  | "descartadas"
  | "todas";

/** Esperando análise: ainda sem nota, analisando agora ou análise falhou. */
function esperandoAnalise(o: Opportunity): boolean {
  return (
    o.stage === "aguardando_decisao" &&
    (o.analysis_status === "analisando" || o.analysis_status === "erro" || o.score == null)
  );
}

const FILTROS_PIPELINE: {
  id: FiltroPipeline;
  label: string;
  nota: string;
  vazio: string;
  match: (o: Opportunity) => boolean;
}[] = [
  {
    id: "aprovacao",
    label: "Esperando aprovação",
    nota: "Todas esperando tua decisão, qualquer nota, da maior pra menor. A nota vai ao lado de cada uma.",
    vazio: "Nenhuma proposta esperando tua aprovação agora. Projeto novo entra aqui com nota e motivo.",
    match: (o) => o.stage === "aguardando_decisao",
  },
  {
    id: "analise",
    label: "Esperando análise",
    nota: "Ainda sem nota ou com a análise rodando. Clica em Analisar pra mim no cartão que eu analiso.",
    vazio: "Nada esperando análise: tudo que aguarda aprovação já tem nota.",
    match: esperandoAnalise,
  },
  {
    id: "pendentes",
    label: "Pendentes de envio",
    nota: "Aprovadas que ainda não saíram, com o porquê de cada uma. Sai sozinho pela nuvem quando liberar, sem você conferir.",
    vazio: "Nenhuma pendente: tudo que foi aprovado já saiu.",
    match: (o) => o.stage === "proposta_preparada",
  },
  {
    id: "enviadas",
    label: "Enviadas",
    nota: "Propostas que já saíram e esperam resposta.",
    vazio: "Nenhuma proposta enviada esperando resposta agora.",
    match: (o) => o.stage === "proposta_enviada",
  },
  {
    id: "responderam",
    label: "Responderam",
    nota: "Quem já respondeu a proposta.",
    vazio: "Ninguém respondeu ainda nesta etapa.",
    match: (o) => o.stage === "respondeu",
  },
  {
    id: "reuniao",
    label: "Reunião",
    nota: "Quem virou reunião.",
    vazio: "Nenhuma reunião marcada nesta etapa.",
    match: (o) => o.stage === "reuniao",
  },
  {
    id: "fechadas",
    label: "Fechadas",
    nota: "Trabalhos fechados.",
    vazio: "Nenhum trabalho fechado ainda.",
    match: (o) => o.stage === "fechado",
  },
  {
    id: "sem_resposta",
    label: "Sem resposta",
    nota: "Enviadas que ficaram sem resposta.",
    vazio: "Nenhuma proposta sem resposta nesta etapa.",
    match: (o) => o.stage === "sem_resposta",
  },
  {
    id: "descartadas",
    label: "Descartadas",
    nota: "O que você descartou.",
    vazio: "Nada descartado.",
    match: (o) => o.stage === "descartado",
  },
  {
    id: "todas",
    label: "Todas",
    nota: "A pipeline inteira numa lista só, nota ao lado de cada cartão.",
    vazio: "Nenhuma oportunidade no painel ainda.",
    match: () => true,
  },
];

/**
 * Por que a aprovada ainda não saiu (aba Pendentes): o
 * motivo em palavras simples, sem ele precisar caçar no cartão misturado.
 */
function porquePendente(o: Opportunity): string {
  const send = o.send_status ?? "nao_agendado";
  const liberacao = liberacaoFutura(o);
  const quando = scheduledLabelCurto(o.scheduled_for);
  const nota = (o.workflow_note ?? "").replace(/^Ainda não foi enviada:\s*/i, "").trim();
  if (send === "erro") {
    return nota
      ? `Travou: ${nota.charAt(0).toLowerCase()}${nota.slice(1)}`
      : "Travou: a plataforma não deixou enviar. Clica em Enviar agora pra tentar de novo.";
  }
  if (send === "enviando") return "Enviando agora pela nuvem.";
  if (send === "aguardando_nuvem" || send === "aguardando_chrome") {
    const retry = o.next_retry_at ? new Date(o.next_retry_at) : null;
    const hora =
      retry && !Number.isNaN(retry.getTime())
        ? retry.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
        : null;
    return `Na fila da nuvem: a última tentativa não saiu e tento de novo sozinho${hora ? ` às ${hora}` : " em poucos minutos"}. Não precisa deixar nada aberto.${nota && !/fila da nuvem/i.test(nota) ? ` Motivo da última tentativa: ${nota}` : ""}`;
  }
  if (send === "agendado" || (send === "preparando" && o.proposal_text && quando)) {
    if (liberacao) {
      return `Ainda não liberou na plataforma (exclusividade ou cota). Libera em ${scheduledLabelCurto(liberacao)} e o envio já está agendado pra essa hora: sai sozinho pela nuvem, sem você conferir.`;
    }
    return quando
      ? `Envio agendado para ${quando}. Sai sozinho nessa hora pela nuvem.`
      : "Está marcada como agendada, mas sem dia e hora gravados. Agenda de novo aqui embaixo pra garantir.";
  }
  if (send === "preparando") {
    return "Estou preparando o texto da proposta. Quando ficar pronto, envio na hora se já liberou ou agendo pra liberação, sozinho.";
  }
  if (liberacao) {
    return `Aprovada, mas ainda não liberou na plataforma: libera em ${scheduledLabelCurto(liberacao)}. Clica em Agendar pra liberação que eu deixo marcado e envio sozinho nessa hora.`;
  }
  return "Aprovada, mas o envio ainda não foi marcado. Clica em Enviar agora que eu envio pela nuvem.";
}

/** Ordem da lista: decisão por nota (destaque primeiro); pendente pelo que sai antes. */
function ordenarPropostas(items: Opportunity[], filtro: FiltroPipeline): Opportunity[] {
  const copia = [...items];
  if (filtro === "aprovacao" || filtro === "analise") {
    return copia.sort(
      (a, b) =>
        Number(emDestaque(b)) - Number(emDestaque(a)) ||
        (b.score ?? -1) - (a.score ?? -1) ||
        String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")),
    );
  }
  if (filtro === "pendentes") {
    const chave = (o: Opportunity) =>
      o.send_status === "erro" ? "" : (o.scheduled_for ?? o.liberacao_em ?? "9999");
    return copia.sort((a, b) => chave(a).localeCompare(chave(b)));
  }
  return copia;
}

/** "15/12 às 09h30" a partir do ISO do rascunho_em. */
function rascunhoEmLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} às ${pad(d.getHours())}h${pad(d.getMinutes())}`;
}

/** Texto em frases curtas, uma por linha: nada de parede de texto. */
function TextoSimples({ texto }: { texto: string }) {
  const frases = texto
    .split(/(?<=[.!?])\s+(?=[A-ZÀ-Ú0-9“"])/)
    .map((f) => f.trim())
    .filter(Boolean);
  if (frases.length <= 1) return <p>{texto}</p>;
  return (
    <ul className="simples-lista">
      {frases.map((f, i) => (
        <li key={i}>{f}</li>
      ))}
    </ul>
  );
}


/**
 * Cartão antigo com texto técnico e longo: no caso do link errado, o
 * "Por quê" mostra a versão simples primeiro e os detalhes da leitura
 * ficam num "Ver os detalhes", pra quem quiser conferir. Nos outros, a
 * explicação aparece inteira, frase por linha. O dado guardado não muda.
 */
function linkErradoInfo(o: Opportunity): { outroProjeto: string | null; cancelado: boolean } | null {
  const texto = `${o.muse_note ?? ""} ${o.next_step ?? ""}`;
  if (!/link errado|abre outro projeto/i.test(texto)) return null;
  const m = texto.match(/abre outro projeto,?\s*'([^']+)'/i);
  return { outroProjeto: m?.[1] ?? null, cancelado: /cancelado/i.test(texto) };
}

function ExplicacaoSimples({ o }: { o: Opportunity }) {
  const texto = o.muse_note ?? "";
  const linkErrado = linkErradoInfo(o);
  if (linkErrado) {
    return (
      <>
        <ul className="simples-lista">
          <li>O e-mail fala deste trabalho aqui do título.</li>
          <li>
            Mas o link abre outro trabalho
            {linkErrado.outroProjeto ? <>: “{linkErrado.outroProjeto}”</> : ""}
            {linkErrado.cancelado ? ", que já foi cancelado" : ""}.
          </li>
          <li>Por isso ainda não dá pra saber se este trabalho existe de verdade.</li>
          <li>Clica em Conferir projeto pra ver com teus olhos, ou em Confere pra mim que eu vejo.</li>
        </ul>
        <details style={{ marginTop: 12 }}>
          <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>
            Ver os detalhes da leitura
          </summary>
          <p className="rascunho" style={{ whiteSpace: "pre-wrap" }}>{texto}</p>
        </details>
      </>
    );
  }
  // Nada escondido atrás de "Ver o resto da análise": era justamente a
  // parte que explicava o veredito que ficava fora da tela.
  return <TextoSimples texto={texto} />;
}

/** Um motivo por linha; aceita linha começando com "- " ou "• ". */
function linhasPontos(texto: string | null | undefined): string[] {
  return (texto ?? "")
    .split("\n")
    .map((l) => l.replace(/^\s*[-•]\s*/, "").trim())
    .filter(Boolean);
}

/**
 * Por que sim e por que não, lado a lado (cartão
 * do home office 3D): o veredito sozinho não bastava. Os dois lados
 * aparecem sempre que a análise trouxe algum deles; lado vazio diz que
 * não foi anotado, em vez de sumir e deixar a dúvida. Cartão antigo, sem
 * pontos guardados, não ganha motivo inventado: fica só o texto que já
 * tinha, e "Analisar de novo" preenche os dois lados.
 */
function PontosAnalise({ o }: { o: Opportunity }) {
  // O cartão lê o contrato: analise.bom e analise.ruim (espelho antigo
  // só como reserva de cartão que ainda não foi regravado).
  const aFavor = linhasPontos(o.analise?.bom || o.good_points);
  const contra = linhasPontos(o.analise?.ruim || o.bad_points);
  if (aFavor.length === 0 && contra.length === 0) return null;
  const bloco = (
    titulo: string,
    pontos: string[],
    vazio: string,
    classe: string,
    icone: React.ReactNode,
  ) => (
    <div className={`pontos-bloco ${classe}`}>
      <h5>
        {icone}
        {titulo}
      </h5>
      {pontos.length > 0 ? (
        <ul>
          {pontos.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      ) : (
        <p className="pequeno">{vazio}</p>
      )}
    </div>
  );
  return (
    <div className="pontos-analise">
      {bloco(
        "O que está a favor",
        aFavor,
        "Nada anotado a favor nesta análise.",
        "pontos-favor",
        <svg {...ICON}><path d="M20 6 9 17l-5-5" /></svg>,
      )}
      {bloco(
        "O que está contra",
        contra,
        "Nada anotado contra nesta análise.",
        "pontos-contra",
        <svg {...ICON}><path d="M18 6 6 18M6 6l12 12" /></svg>,
      )}
    </div>
  );
}

/** "O que fazer agora" em palavras simples, mesmo em cartão antigo. */
function proximoSimples(o: Opportunity): string {
  if (linkErradoInfo(o)) {
    return "Clica em Conferir projeto e vê qual projeto abre, ou em Confere pra mim que eu vejo. Se abrir este trabalho, aprova. Se abrir outro, descarta.";
  }
  return o.next_step ?? "";
}

/**
 * Cartão de decisão da lista única: análise em linguagem simples, nota
 * ao lado do título e um botão só de Aprovar. Aprovar envia agora se já
 * liberou; se ainda não liberou, agenda pra liberação e envia sozinho,
 * ele não confere horário nenhum.
 */
/** Checagem sim/não do rascunho: o painel confere o que dá para ler; o resto o dono marca. */
function CartaoChecagem({
  lista,
  respostas,
  setRespostas,
  assumiu,
  setAssumiu,
  ocupado,
  corrigir,
}: {
  lista: ItemDaChecagem[];
  respostas: Respostas;
  setRespostas: (r: Respostas) => void;
  assumiu: boolean;
  setAssumiu: (v: boolean) => void;
  ocupado: boolean;
  corrigir: () => void;
}) {
  if (lista.length === 0) return null;
  const { passaram, falharam, pendentes, total } = resumoDaChecagem(lista, respostas);
  const temFalha = falharam.length > 0 || pendentes.length > 0;
  return (
    <div className="checagem" style={{ marginTop: 16 }}>
      <p className="checagem-resumo" role="status">
        Passou {passaram.length} de {total}. Não passou {falharam.length}.
        {pendentes.length > 0 ? ` Falta responder ${pendentes.length}.` : ""}
      </p>
      <ul className="checagem-lista">
        {lista.map((c) => {
          const r = respostaDe(c, respostas);
          const classe = r === true ? "checagem-ok" : r === false ? "checagem-falhou" : "";
          return (
            <li key={c.id} className={classe}>
              <span className="checagem-marca" aria-hidden="true">
                {r === true ? "✓" : r === false ? "✕" : "?"}
              </span>
              <span className="checagem-texto">
                <span>
                  {c.pergunta}{" "}
                  <span className="sr-only">{r === true ? "Sim." : r === false ? "Não." : "Sem resposta."}</span>
                </span>
                {c.detalhe && <span className="checagem-detalhe pequeno">{c.detalhe}</span>}
                {c.quem === "dono" && (
                  <span className="acoes checagem-sim-nao">
                    <button
                      className={r === true ? "btn btn-primario btn-pequeno" : "btn btn-discreto btn-pequeno"}
                      aria-pressed={r === true}
                      disabled={ocupado}
                      onClick={() => setRespostas({ ...respostas, [c.id]: true })}
                    >
                      Sim
                    </button>
                    <button
                      className={r === false ? "btn btn-secundario btn-pequeno" : "btn btn-discreto btn-pequeno"}
                      aria-pressed={r === false}
                      disabled={ocupado}
                      onClick={() => setRespostas({ ...respostas, [c.id]: false })}
                    >
                      Não
                    </button>
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {temFalha && (
        <>
          <div className="acoes" style={{ marginTop: 12 }}>
            <button className="btn btn-secundario btn-pequeno" disabled={ocupado} onClick={corrigir}>
              Corrigir rascunho
            </button>
          </div>
          <label className="checagem-assumo">
            <input type="checkbox" checked={assumiu} onChange={(e) => setAssumiu(e.target.checked)} />
            <span>Assumo as falhas e quero aprovar assim</span>
          </label>
        </>
      )}
    </div>
  );
}

function CartaoDecisao({
  o,
  novosIds,
  busy,
  run,
}: {
  o: Opportunity;
  novosIds: string[];
  busy: string | null;
  run: RunFn;
}) {
  const [editing, setEditing] = useState(false);
  const [schedule, setSchedule] = useState<string | null>(null);
  const [rascunhoEditando, setRascunhoEditando] = useState(false);
  const [rascunhoTexto, setRascunhoTexto] = useState("");
  const textoRascunho = o.rascunho || o.proposal_text || "";
  const [respostas, setRespostas] = useState<Respostas>({});
  const [assumiu, setAssumiu] = useState(false);
  // Rascunho novo, checagem nova: as respostas antigas não valem para outro texto.
  useEffect(() => {
    setRespostas({});
    setAssumiu(false);
  }, [textoRascunho]);
  const checagem = textoRascunho
    ? checarRascunho(textoRascunho, {
        canal: o.platform,
        titulo: o.title,
        nota: o.score ?? null,
        sinais: [],
        rascunhoEm: o.rascunho_em ?? null,
        enviadoEm: null,
      })
    : [];
  const checagemLibera = !textoRascunho || liberaAprovar(checagem, respostas, assumiu);
  {
            const analisando = o.analysis_status === "analisando";
            const analisePronta =
              o.analysis_status === "pronta" ||
              o.score != null ||
              Boolean(o.analise?.bom || o.analise?.ruim || o.good_points || o.bad_points) ||
              /analis|recomenda/i.test(o.analise?.conclusao || o.muse_note || "");
            const veredito = analisando ? null : vereditoDe(o);
            const banner = analisando
              ? {
                  titulo: "Analisando…",
                  sub: "Espera um pouco. A resposta volta neste cartão, sem precisar conversar.",
                  classe: "veredito-neutro",
                }
              : o.analysis_status === "erro"
                ? {
                    titulo: "A análise não voltou",
                    sub: "Clica em Analisar de novo que eu tento outra vez. Nada foi enviado.",
                    classe: "veredito-alerta",
                  }
                : veredito
                ? VEREDITO_TEXTO[veredito]
                : {
                    titulo: "Ainda não analisei este",
                    sub: "Clica em Analisar pra mim que eu digo se vale a pena, quanto cobrar e o que fazer.",
                    classe: "veredito-neutro",
                  };
            const rotaUrl = o.check_url || o.source_url;
            const textoCartao = `${o.muse_note ?? ""} ${o.next_step ?? ""}`.toLowerCase();
            // O que conferir, só quando diz algo além do próprio botão:
            // "conferir projeto" gravado não vira texto repetido na tela.
            const checkTexto = (o.check_label ?? "").trim();
            const oQueConferir =
              checkTexto && !/^conferir( agora)?[:\s]*(o\s+)?projeto\.?$/i.test(checkTexto)
                ? checkTexto
                : /link errado|abre outro projeto/.test(textoCartao)
                  ? "Abrir o link e ver qual projeto abre"
                  : "";
            const precisaConferir =
              veredito === "conferir_antes" ||
              (Boolean(o.check_label) && o.analysis_status !== "pronta" && !analisePronta);
            const destaque = emDestaque(o);
            const liberacao = liberacaoFutura(o);
            const quando = schedule ?? defaultSchedule(o);
            return (
              <li key={o.id} className="item">
                {editing ? (
                  <OpportunityForm
                    initial={o}
                    submitLabel="Salvar"
                    busy={busy === `upd-${o.id}`}
                    platforms={MAIN_PLATFORMS}
                    onCancel={() => setEditing(false)}
                    onSubmit={async (v) => {
                      if (await run(`upd-${o.id}`, "updateOpportunity", { id: o.id, ...v })) setEditing(false);
                    }}
                  />
                ) : (
                  <>
                    <h3>{o.title}</h3>
                    <div className="chips">
                      {o.teste && <span className="chip chip-forte">Teste: nada é enviado</span>}
                      {o.score != null ? (
                        <span className="chip chip-forte num">
                          Nota {o.score} de 10 · chance {o.score >= 7 ? "boa" : o.score >= 5 ? "média" : "fraca"}
                        </span>
                      ) : (
                        <span className="chip">Sem nota ainda</span>
                      )}
                      {novosIds.includes(o.id) && <span className="chip chip-ok">Novo</span>}
                      {temPotencial(o) && <span className="chip chip-ok">Tem potencial</span>}
                      {destaque && <span className="chip chip-ok">Em destaque até você decidir</span>}
                      <span className="chip">{rotuloPlataforma(o.platform)}</span>
                    </div>
                    <p className="situacao-linha">Ainda NÃO foi enviada. Está esperando tua decisão.</p>
                    {destaque && (
                      <div className="veredito situacao veredito-espera" role="status">
                        <span>
                          {analisando
                            ? "Você pediu pra conferir: estou conferindo e este cartão fica em destaque até você decidir."
                            : `Você pediu pra conferir: a conferência está neste cartão e ele fica em destaque até você decidir. Aprova ou descarta aqui embaixo.`}
                        </span>
                      </div>
                    )}
                    {(o.nota_motivo || o.score != null) && (
                      <div className="simples-secao">
                        <h4>Motivo da nota</h4>
                        {o.nota_motivo ? (
                          <TextoSimples texto={o.nota_motivo} />
                        ) : linhasPontos(o.analise?.bom || o.good_points).length > 0 ||
                          linhasPontos(o.analise?.ruim || o.bad_points).length > 0 ? (
                          <ul className="simples-lista">
                            {linhasPontos(o.analise?.bom || o.good_points)
                              .slice(0, 1)
                              .map((linha, i) => (
                                <li key={`favor-${i}`}>A favor: {linha}</li>
                              ))}
                            {linhasPontos(o.analise?.ruim || o.bad_points)
                              .slice(0, 1)
                              .map((linha, i) => (
                                <li key={`contra-${i}`}>Contra: {linha}</li>
                              ))}
                          </ul>
                        ) : (
                          <p className="pequeno">
                            Motivo ainda não anotado. Clica em Analisar pra mim que eu gravo nota,
                            motivo e, se for 7 ou mais, o rascunho.
                          </p>
                        )}
                      </div>
                    )}

                    <div className={`veredito ${banner.classe}`} role="status">
                      <strong>{banner.titulo}</strong>
                      <span>{banner.sub}</span>
                    </div>

                    {precisaConferir && (
                      <>
                        {oQueConferir && (
                          <p className="pequeno" style={{ marginTop: 12 }}>
                            O que conferir: {oQueConferir}
                          </p>
                        )}
                        {/* Dois caminhos, sem repetir: o usuário confere no
                            projeto, ou o agente confere e devolve no cartão. */}
                        <div className="conferir-acoes">
                          {rotaUrl && (
                            <a
                              className="btn btn-primario"
                              href={rotaUrl}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Conferir projeto
                            </a>
                          )}
                          <button
                            className="btn btn-secundario"
                            disabled={busy !== null || analisando}
                            aria-busy={analisando}
                            onClick={() => run(`an-${o.id}`, "requestAnalysis", { id: o.id })}
                          >
                            {analisando
                              ? "Conferindo…"
                              : busy === `an-${o.id}`
                                ? "Pedindo…"
                                : "Confere pra mim"}
                          </button>
                        </div>
                        {!rotaUrl && (
                          <p className="pequeno" style={{ marginTop: 8 }}>
                            Não tenho o link direto aqui. Clica em Confere pra mim que eu procuro e
                            confiro.
                          </p>
                        )}
                      </>
                    )}

                    {(o.muse_note || o.good_points || o.bad_points) && (
                      <div className="simples-secao">
                        <h4>
                          {!analisePronta
                            ? "O que chegou"
                            : veredito === "propor"
                              ? "Por que vale a pena"
                              : veredito === "nao_propor"
                                ? "Por que não vale a pena"
                                : veredito === "conferir_antes"
                                  ? "Por que ainda não dá pra aprovar"
                                  : "Por quê"}
                        </h4>
                        {o.muse_note &&
                          (analisePronta ? (
                            <ExplicacaoSimples o={o} />
                          ) : (
                            <TextoSimples texto={o.muse_note} />
                          ))}
                        {analisePronta && <PontosAnalise o={o} />}
                        {analisePronta && !analisando && !o.good_points && !o.bad_points && (
                          <p className="pequeno" style={{ marginTop: 12 }}>
                            Esta análise é de antes da separação dos lados. Clica em{" "}
                            {precisaConferir ? "Confere pra mim" : "Analisar de novo"} que eu
                            refaço já separando o que está a favor e o que está contra.
                          </p>
                        )}
                      </div>
                    )}

                    {(o.value !== null || o.next_step) && (
                      <div className="fatos">
                        {o.value !== null && (
                          <div className="fato">
                            <h4>{veredito === "conferir_antes" ? "Se estiver tudo certo, cobrar" : "Quanto cobrar"}</h4>
                            <p className="fato-valor num">
                              {brl(o.value)}
                              {o.value_max != null && o.value_max !== o.value ? ` a ${brl(o.value_max)}` : ""}
                            </p>
                            <p className="pequeno">
                              {veredito === "conferir_antes"
                                ? "Só vale se a conferência confirmar que o trabalho é esse mesmo."
                                : "É a faixa que vai na proposta."}
                            </p>
                          </div>
                        )}
                        {o.next_step && (
                          <div className="fato">
                            <h4>O que fazer agora</h4>
                            <TextoSimples texto={proximoSimples(o)} />
                          </div>
                        )}
                      </div>
                    )}

                    <div className="simples-secao">
                      <h4>
                        Rascunho da proposta (ainda não enviado)
                        {rascunhoEmLabel(o.rascunho_em) && (
                          <> · gravado em {rascunhoEmLabel(o.rascunho_em)}</>
                        )}
                      </h4>
                      {rascunhoEditando ? (
                        <>
                          <label className="sr-only" htmlFor={`rascunho-${o.id}`}>
                            Rascunho da proposta de {o.title}
                          </label>
                          <textarea
                            id={`rascunho-${o.id}`}
                            className="campo"
                            style={{ minHeight: 160 }}
                            value={rascunhoTexto}
                            onChange={(e) => setRascunhoTexto(e.target.value)}
                          />
                          <p className="pequeno" style={{ marginTop: 8 }}>
                            Salvar o rascunho só grava o texto no cartão. Não envia, não aprova e
                            não agenda nada.
                          </p>
                          <div className="acoes" style={{ marginTop: 8 }}>
                            <button
                              className="btn btn-primario btn-pequeno"
                              disabled={busy !== null || !rascunhoTexto.trim()}
                              onClick={async () => {
                                if (
                                  await run(`rasc-${o.id}`, "saveRascunho", {
                                    id: o.id,
                                    rascunho: rascunhoTexto.trim(),
                                  })
                                )
                                  setRascunhoEditando(false);
                              }}
                            >
                              {busy === `rasc-${o.id}` ? "Salvando" : "Salvar rascunho"}
                            </button>
                            <button
                              className="btn btn-discreto btn-pequeno"
                              disabled={busy !== null}
                              onClick={() => setRascunhoEditando(false)}
                            >
                              Cancelar
                            </button>
                          </div>
                        </>
                      ) : o.rascunho || o.proposal_text ? (
                        <>
                          <p className="rascunho" style={{ whiteSpace: "pre-wrap", marginTop: 0 }}>
                            {o.rascunho || o.proposal_text}
                          </p>
                          <div className="acoes" style={{ marginTop: 8 }}>
                            <button
                              className="btn btn-discreto btn-pequeno"
                              disabled={busy !== null}
                              onClick={() => {
                                setRascunhoTexto(o.rascunho || o.proposal_text || "");
                                setRascunhoEditando(true);
                              }}
                            >
                              Editar rascunho
                            </button>
                          </div>
                          <CartaoChecagem
                            lista={checagem}
                            respostas={respostas}
                            setRespostas={setRespostas}
                            assumiu={assumiu}
                            setAssumiu={setAssumiu}
                            ocupado={busy !== null}
                            corrigir={() => {
                              setRascunhoTexto(textoRascunho);
                              setRascunhoEditando(true);
                            }}
                          />
                        </>
                      ) : (
                        <>
                          <p className="pequeno">
                            {o.score != null && o.score >= 7
                              ? "Rascunho ainda não escrito neste cartão. Clica em Analisar pra mim que eu escrevo citando o pedido, ou escreve aqui."
                              : "Sem rascunho ainda. Se aprovar, preparo o texto e envio ou agendo pra liberação; ou clica em Analisar pra mim que eu escrevo antes."}
                          </p>
                          <div className="acoes" style={{ marginTop: 8 }}>
                            <button
                              className="btn btn-secundario btn-pequeno"
                              disabled={busy !== null}
                              onClick={() => {
                                setRascunhoTexto("");
                                setRascunhoEditando(true);
                              }}
                            >
                              Escrever rascunho
                            </button>
                          </div>
                        </>
                      )}
                    </div>

                    <div className="acoes" style={{ marginTop: 16 }}>
                      {/* Faltando conferir, o "Confere pra mim" lá em cima já
                          é este botão; aqui ele não se repete. */}
                      {!precisaConferir && (
                        <button
                          className="btn btn-secundario"
                          disabled={busy !== null || analisando}
                          aria-busy={analisando}
                          onClick={() => run(`an-${o.id}`, "requestAnalysis", { id: o.id })}
                        >
                          {analisando
                            ? "Analisando…"
                            : analisePronta
                              ? "Analisar de novo"
                              : "Analisar pra mim"}
                        </button>
                      )}
                      {!precisaConferir && rotaUrl && (
                        <a className="btn btn-secundario" href={rotaUrl} target="_blank" rel="noreferrer">
                          Conferir projeto
                        </a>
                      )}
                      <button className="btn btn-discreto" disabled={busy !== null} onClick={() => setEditing(true)}>
                        Editar
                      </button>
                      <button className="btn btn-discreto" disabled={busy !== null} onClick={() => run(`no-${o.id}`, "setStage", { id: o.id, stage: "descartado" })}>
                        Descartar
                      </button>
                      {destaque && !analisando && (o.score == null || o.score < 7) && (
                        <button
                          className="btn btn-discreto"
                          disabled={busy !== null}
                          onClick={() => run(`pin-${o.id}`, "clearDecisionPin", { id: o.id })}
                        >
                          {busy === `pin-${o.id}` ? "Tirando" : "Já vi, tirar do destaque"}
                        </button>
                      )}
                    </div>

                    <div className="aprovar-area">
                      <p className="aprovar-titulo">
                        {veredito === "conferir_antes"
                          ? "Só aprova depois de conferir:"
                          : veredito === "nao_propor"
                            ? "Aprovar mesmo assim:"
                            : "Aprovar:"}
                      </p>
                      <p className="pequeno" style={{ marginBottom: 12 }}>
                        {o.teste ? (
                          <>
                            Cartão de teste: aprovar não envia nada. Enviar agora marca como
                            enviado de teste na hora; agendar marca na hora escolhida.
                          </>
                        ) : liberacao ? (
                          <>
                            Ainda não liberou na plataforma: libera{" "}
                            <strong className="num">{scheduledLabelCurto(liberacao)}</strong>.
                            Clicando em Aprovar, deixo agendada pra essa hora e envio sozinho
                            pela nuvem. Você não precisa conferir nada.
                          </>
                        ) : o.liberacao_em ? (
                          <>
                            Já liberou na plataforma (em{" "}
                            <span className="num">{scheduledLabelCurto(o.liberacao_em)}</span>).
                            Clicando em Aprovar, envio agora pela nuvem.
                          </>
                        ) : (
                          <>
                            Clicando em Aprovar, eu confiro a liberação na plataforma: se já
                            liberou, envio agora pela nuvem; se ainda não, agendo pra hora da
                            liberação e envio sozinho. Você não precisa conferir nada.
                          </>
                        )}
                      </p>
                      <div className="acoes">
                        <button
                          className={veredito === "propor" || !veredito ? "btn btn-primario" : "btn btn-secundario"}
                          disabled={busy !== null || !checagemLibera}
                          onClick={() => run(`ok-${o.id}`, "approveAndPrepare", { id: o.id, mode: "agora", scheduledFor: null })}
                        >
                          {busy === `ok-${o.id}`
                            ? "Aprovando…"
                            : veredito === "nao_propor" || veredito === "conferir_antes"
                              ? "Aprovar mesmo assim"
                              : "Aprovar"}
                        </button>
                      </div>
                      {!checagemLibera && (
                        <p className="pequeno" role="status" style={{ marginTop: 8 }}>
                          Para aprovar, corrija o rascunho ou marque que assume as falhas.
                        </p>
                      )}
                      <details style={{ marginTop: 12 }}>
                        <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13, color: "var(--texto-2)" }}>
                          Agendar pra outro horário (opcional)
                        </summary>
                        <p className="pequeno" style={{ marginTop: 8 }}>
                          Só se quiser espalhar a cota. Horário antes da liberação eu corrijo
                          pra liberação, porque antes a plataforma não deixa enviar.
                        </p>
                        <div className="acoes" style={{ marginTop: 8, alignItems: "flex-end" }}>
                          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <span className="campo-rotulo">Dia e hora do envio</span>
                            <input
                              className="campo num"
                              type="datetime-local"
                              aria-label={`Data e hora do envio de ${o.title}`}
                              value={quando}
                              onChange={(e) => setSchedule(e.target.value)}
                            />
                          </label>
                          <button
                            className="btn btn-secundario"
                            disabled={busy !== null || !quando || !checagemLibera}
                            onClick={() => run(`ag-${o.id}`, "approveAndPrepare", { id: o.id, mode: "agendar", scheduledFor: quando })}
                          >
                            {busy === `ag-${o.id}` ? "Agendando" : "Aprovar e agendar"}
                          </button>
                        </div>
                      </details>
                    </div>
                  </>
                )}
              </li>
    );
  }
}

const FUSOS = [
  "America/Sao_Paulo",
  "America/Fortaleza",
  "America/Recife",
  "America/Bahia",
  "America/Manaus",
  "America/Cuiaba",
  "America/Porto_Velho",
  "America/Rio_Branco",
  "America/Noronha",
  "UTC",
];

/**
 * Configuração de quem usa o painel: nome,
 * @ do Instagram e fuso eram fixos. Agora cada painel guarda
 * os seus no servidor; horário de envio usa esse fuso.
 */
function Configuracao({ config, onSaved }: { config: PanelConfig; onSaved: () => Promise<void> }) {
  const [nome, setNome] = useState(config.nome);
  const [empresa, setEmpresa] = useState(config.instagramEmpresa);
  const [pessoal, setPessoal] = useState(config.instagramPessoal);
  const [fuso, setFuso] = useState(config.fuso);
  const [estado, setEstado] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  // Configuração que chega do servidor preenche o formulário sem apagar
  // o que a pessoa está digitando agora.
  const [ultimaDoServidor, setUltimaDoServidor] = useState(config);
  if (config !== ultimaDoServidor) {
    setUltimaDoServidor(config);
    if (!salvando) {
      setNome(config.nome);
      setEmpresa(config.instagramEmpresa);
      setPessoal(config.instagramPessoal);
      setFuso(config.fuso);
    }
  }
  const campo = { display: "flex", flexDirection: "column", gap: 4 } as const;
  return (
    <Bloco id="t-config" title="Configuração do painel">
      <form
        className="bloco-corpo"
        style={{ display: "grid", gap: 12 }}
        onSubmit={async (e) => {
          e.preventDefault();
          setSalvando(true);
          setEstado(null);
          try {
            await api.setConfig({
              nome: nome.trim(),
              instagramEmpresa: empresa.trim(),
              instagramPessoal: pessoal.trim(),
              fuso,
            });
            await onSaved();
            setEstado("Guardado. Vale neste painel, em qualquer aparelho.");
          } catch (err) {
            setEstado(err instanceof Error ? err.message : "Não consegui guardar. Tenta de novo.");
          } finally {
            setSalvando(false);
          }
        }}
      >
        <label style={campo}>
          <span className="campo-rotulo">Nome que aparece no painel</span>
          <input className="campo" {...FIELDS.setConfig.nome} value={nome} onChange={(e) => setNome(e.target.value)} />
        </label>
        <label style={campo}>
          <span className="campo-rotulo">Instagram da empresa</span>
          <input className="campo" {...FIELDS.setConfig.instagramEmpresa} required={false} placeholder="@suaempresa" value={empresa} onChange={(e) => setEmpresa(e.target.value)} />
        </label>
        <label style={campo}>
          <span className="campo-rotulo">Instagram pessoal</span>
          <input className="campo" {...FIELDS.setConfig.instagramPessoal} required={false} placeholder="@seuusuario" value={pessoal} onChange={(e) => setPessoal(e.target.value)} />
        </label>
        <label style={campo}>
          <span className="campo-rotulo">Fuso dos horários de envio</span>
          <select className="campo" value={fuso} onChange={(e) => setFuso(e.target.value)}>
            {[...new Set([fuso, ...FUSOS])].map((f) => (
              <option key={f} value={f}>{f.replace("America/", "").replace(/_/g, " ")}</option>
            ))}
          </select>
        </label>
        {estado && <p className="pequeno" role="status">{estado}</p>}
        <button className="btn btn-secundario" disabled={salvando || !nome.trim()}>
          {salvando ? "Guardando" : "Guardar configuração"}
        </button>
      </form>
    </Bloco>
  );
}

/**
 * Testar o botão Aprovar sem enviar nada.
 * Cria um cartão sem link e sem cliente; aprovar nele só mostra no cartão
 * o que aconteceria. Apagar o cartão pela edição tira ele do painel.
 */
function CartaoDeTeste({ busy, run }: { busy: string | null; run: RunFn }) {
  return (
    <Bloco id="t-teste" title="Testar o botão Aprovar">
      <p className="pequeno" style={{ marginBottom: 12 }}>
        Cria um cartão de teste em Aguardando decisão. Aprovar nele não envia nada nem chama
        agente: o cartão anda de etapa como se tivesse saído, com uma nota dizendo que nada saiu.
        Ele não entra nos números do painel. Depois do teste, apague o cartão na edição.
      </p>
      <button
        className="btn btn-secundario"
        disabled={busy !== null}
        onClick={() => run("cartao-teste", "criarCartaoTeste")}
      >
        {busy === "cartao-teste" ? "Criando" : "Criar cartão de teste"}
      </button>
    </Bloco>
  );
}

function Tasks({
  tasks: all,
  busy,
  run,
  platformOptions,
  id = "t-hoje",
  title = "Trabalho de hoje",
}: {
  tasks: DayTask[];
  busy: string | null;
  run: RunFn;
  /** Plataformas da aba: tarefa nova nasce na aba certa. */
  platformOptions: string[];
  id?: string;
  title?: string;
}) {
  const [titleText, setTitleText] = useState("");
  const [platform, setPlatform] = useState(platformOptions[0] ?? "");
  const today = todayISO();
  // Hoje + atrasada ainda pendente: tarefa de ontem sem fazer não some
  // da tela. Feita antiga sai.
  const tasks = all.filter((t) => !t.date || t.date === today || (t.date < today && !t.done));
  const done = tasks.filter((t) => t.done).length;
  const pct = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  const inputId = `${id}-nova-tarefa`;
  // Lista limpa: pendente primeiro, feita recolhida em
  // "Feitas": a lista mostra o que falta, não o histórico do dia.
  const pendentes = tasks.filter((t) => !t.done);
  const feitas = tasks.filter((t) => t.done);
  const renderTarefa = (t: DayTask) => (
    <li key={t.id} className="tarefa">
                <label>
                  <input
                    type="checkbox"
                    checked={t.done}
                    disabled={busy === `tk-${t.id}`}
                    onChange={() => run(`tk-${t.id}`, "toggleTask", { id: t.id, done: !t.done })}
                  />
                  <span className={t.done ? "feito" : ""}>
                    {t.title}
                    <span className="pequeno" style={{ display: "block" }}>
                      {/* Atrasada não fica esperando pedido: o painel
                          manda conferir sozinho. O selo
                          diz o que está acontecendo, não só o atraso. */}
                      {!t.done && t.check_status === "conferindo" && (
                        <strong style={{ color: "var(--azul-texto)" }}>
                          Conferindo agora sozinho{t.date && t.date < today ? ` · era de ${shortDate(t.date)}` : ""} ·{" "}
                        </strong>
                      )}
                      {!t.done && t.check_status === "precisa_decisao" && (
                        <strong style={{ color: "var(--alerta)" }}>
                          Já conferi, precisa da tua decisão ·{" "}
                        </strong>
                      )}
                      {!t.done && t.check_status === "erro" && (
                        <strong style={{ color: "var(--alerta)" }}>
                          Não consegui conferir ainda, tento de novo sozinho ·{" "}
                        </strong>
                      )}
                      {!t.done && !t.check_status && t.date && t.date < today && (
                        <strong style={{ color: "var(--azul-texto)" }}>
                          Venceu em {shortDate(t.date)}, vou conferir sozinho ·{" "}
                        </strong>
                      )}
                      {rotuloPlataforma(t.platform)}
                    </span>
                    {t.check_note && (
                      <span className="pequeno" style={{ display: "block" }}>
                        {t.check_note}
                      </span>
                    )}
                  </span>
                </label>
                <button className="btn btn-discreto btn-pequeno" aria-label={`Apagar tarefa ${t.title}`} disabled={busy !== null} onClick={() => run(`td-${t.id}`, "deleteTask", { id: t.id })}>
                  Apagar
                </button>
              </li>
  );
  return (
    <Bloco id={id} title={title} aside={<span className="lado">{done} de {tasks.length}</span>}>
      <div className="bloco-corpo">
        <div className="barra" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progresso do dia">
          <span className="verde" style={{ width: `${pct}%` }} />
        </div>
        {tasks.length === 0 ? (
          <p className="pequeno" style={{ marginTop: 16 }}>Sem tarefas para hoje.</p>
        ) : (
          <>
            {pendentes.length === 0 ? (
              <p className="pequeno" style={{ marginTop: 16 }}>Nada pendente. Tudo que era real hoje já foi feito ou fechado.</p>
            ) : (
              <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
                {pendentes.map(renderTarefa)}
              </ul>
            )}
            {feitas.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="pequeno" style={{ cursor: "pointer", minHeight: 36, display: "flex", alignItems: "center" }}>
                  Feitas hoje ({feitas.length})
                </summary>
                <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                  {feitas.map(renderTarefa)}
                </ul>
              </details>
            )}
          </>
        )}
        <form
          style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}
          onSubmit={async (e) => {
            e.preventDefault();
            const v = titleText.trim();
            if (!v) return;
            if (await run("task-add", "addTask", { title: v, date: todayISO(), platform }))
              setTitleText("");
          }}
        >
          <label className="sr-only" htmlFor={inputId}>Nova tarefa</label>
          <input
            id={inputId}
            className="campo"
            style={{ flex: "1 1 180px", width: "auto" }}
            {...FIELDS.addTask.title}
            placeholder="Nova tarefa do dia"
            value={titleText}
            onChange={(e) => setTitleText(e.target.value)}
          />
          <label className="sr-only" htmlFor={`${inputId}-plataforma`}>Plataforma da tarefa</label>
          <select
            id={`${inputId}-plataforma`}
            className="campo"
            style={{ flex: "0 1 180px", width: "auto" }}
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
          >
            {platformOptions.map((p) => (
              <option key={p} value={p}>{rotuloPlataforma(p)}</option>
            ))}
          </select>
          <button className="btn btn-secundario" disabled={busy !== null || !titleText.trim()}>Adicionar</button>
        </form>
      </div>
    </Bloco>
  );
}

function FunnelAndPlatforms({ m, tema, statusAsOf }: { m: FreelaMetrics; tema: Tema; statusAsOf?: string | null }) {
  const grafico = tema === "cinza"
    ? { grade: "#545458", eixo: "#C7C7CC", rotulo: "#F5F5F7", fundo: "#3A3A3C", borda: "#545458", contatos: "#66B0FF", respostas: "#30D158", cursor: "rgba(102,176,255,0.12)" }
    : { grade: "#D2D2D7", eixo: "#515154", rotulo: "#1D1D1F", fundo: "#FFFFFF", borda: "#D2D2D7", contatos: "#0071E3", respostas: "#1E7D3A", cursor: "rgba(0,113,227,0.06)" };
  const funnel = m.funnel.filter((f) => f.count > 0 || ["aguardando_decisao", "proposta_enviada", "respondeu", "reuniao", "fechado"].includes(f.stage));
  const max = Math.max(1, ...funnel.map((f) => f.count));
  const chartH = Math.max(160, m.byPlatform.length * 44 + 40);
  return (
    <>
      <Bloco id="t-funil" title="Funil até aqui">
        <div className="bloco-corpo">
          <ul className="funil">
            {funnel.map((f) => (
              <li key={f.stage}>
                <span className="nome">{STAGE_LABEL[f.stage]}</span>
                <div className="barra">
                  <span
                    className={f.stage === "descartado" || f.stage === "sem_resposta" ? "apagada" : REPLIED.includes(f.stage) ? "verde" : "azul"}
                    style={{ width: `${(f.count / max) * 100}%` }}
                  />
                </div>
                <span className="num" style={{ textAlign: "right" }}>{f.count}</span>
              </li>
            ))}
          </ul>
          <p className="pequeno" style={{ marginTop: 12 }}>
            Só plataformas de freela. Instagram fica na aba própria.
          </p>
        </div>
      </Bloco>

      <Bloco id="t-plataforma" title="Por plataforma de freela">
        <div className="bloco-corpo">
          <div style={{ height: chartH, width: "100%" }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={m.byPlatform} layout="vertical" margin={{ top: 4, right: 12, bottom: 4, left: 4 }} barGap={2}>
                <CartesianGrid horizontal={false} stroke={grafico.grade} />
                <XAxis type="number" allowDecimals={false} tick={{ fill: grafico.eixo, fontSize: 12, fontFamily: "Inter" }} axisLine={{ stroke: grafico.grade }} tickLine={false} />
                <YAxis type="category" dataKey="label" width={96} tick={{ fill: grafico.rotulo, fontSize: 13, fontFamily: "Inter" }} axisLine={false} tickLine={false} />
                <Tooltip
                  cursor={{ fill: grafico.cursor }}
                  contentStyle={{ background: grafico.fundo, border: `1px solid ${grafico.borda}`, borderRadius: 10, fontSize: 13, fontFamily: "Inter", color: grafico.rotulo }}
                  labelStyle={{ color: grafico.rotulo, fontWeight: 600 }}
                />
                <Legend wrapperStyle={{ fontSize: 13, color: grafico.eixo, fontFamily: "Inter" }} />
                <Bar dataKey="contatos" name="Abordagens" fill={grafico.contatos} radius={[0, 4, 4, 0]} barSize={12} />
                <Bar dataKey="respostas" name="Respostas" fill={grafico.respostas} radius={[0, 4, 4, 0]} barSize={12} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          {m.byPlatform.some((p) => p.semAbordagem > 0) && (
            <p className="pequeno" style={{ marginTop: 8 }}>
              Fora do gráfico, sem abordagem registrada:{" "}
              {m.byPlatform.filter((p) => p.semAbordagem > 0).map((p) => `${p.label} +${p.semAbordagem}`).join(" · ")}
            </p>
          )}
          <ul className="detalhes">
            {m.details.map((d) => (
              <li key={d.platform}>
                <div className="detalhe-cabeca">
                  <strong>{d.platform}</strong>
                  <span className="pequeno num">
                    {d.enviadas} {d.enviadas === 1 ? "proposta enviada" : "propostas enviadas"} ·{" "}
                    {d.respostas} {d.respostas === 1 ? "resposta" : "respostas"}
                  </span>
                </div>
                <p className="pequeno num">
                  {d.aguardando} aguardando decisão · {d.preparadas}{" "}
                  {d.preparadas === 1 ? "proposta preparada" : "propostas preparadas"}
                  {d.abordagens > 0 && (
                    <> · {d.abordagens} {d.platform === "LinkedIn" ? "convites" : "abordagens"} registrados</>
                  )}
                </p>
                <p className="pequeno">
                  <span className="chip chip-forte">Trava ligada</span> nada sai sem você aprovar · {conferenciaLabel(statusAsOf)}
                </p>
                {d.ultimaNota && (
                  <p className="pequeno">
                    {d.ultimaNota}
                    {d.ultimaData && <> ({shortDate(d.ultimaData)})</>}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <p className="pequeno" style={{ marginTop: 12 }}>
            A taxa do topo conta propostas enviadas. Convites do LinkedIn aparecem aqui, fora da taxa.
          </p>
        </div>
      </Bloco>
    </>
  );
}

/**
 * Lista única de propostas com a pipeline logo no topo: o filtro de etapa fica em cima, antes dos cartões, pra
 * ele decidir o que ver sem rolar até o fim da página. Esperando
 * aprovação mostra TODAS, qualquer nota, com a nota ao lado; Pendentes
 * mostra as aprovadas que ainda não saíram, com o porquê de cada uma.
 */
function Propostas({
  items,
  filtro,
  setFiltro,
  novosIds,
  busy,
  run,
}: {
  items: Opportunity[];
  filtro: FiltroPipeline;
  setFiltro: (f: FiltroPipeline) => void;
  novosIds: string[];
  busy: string | null;
  run: RunFn;
}) {
  const [platform, setPlatform] = useState<string>("todas");
  const [adding, setAdding] = useState(false);
  const [busca, setBusca] = useState("");

  const atual =
    FILTROS_PIPELINE.find((f) => f.id === filtro) ??
    ({ id: filtro, label: "", nota: "", vazio: "", match: () => false } as const);
  const termo = busca.trim().toLowerCase();
  const visible = ordenarPropostas(
    items.filter(
      (o) =>
        atual.match(o) &&
        (platform === "todas" || o.platform === platform) &&
        (!termo || `${o.title} ${o.platform}`.toLowerCase().includes(termo)),
    ),
    filtro,
  );
  const semTeste = visible.filter((o) => !o.teste).length;

  return (
    <Bloco
      id="t-propostas"
      title="Propostas"
      aside={
        <button className="btn btn-secundario btn-pequeno" onClick={() => setAdding((v) => !v)}>
          {adding ? "Fechar" : "Nova oportunidade"}
        </button>
      }
    >
      {/* Pipeline no topo: etapa que ele quer ver, com a contagem de cada uma.
          O cartão de teste aparece na lista, mas não entra nas contagens (como no resto do painel). */}
      <div className="filtro-etapas" role="group" aria-label="Filtrar propostas por etapa">
        {FILTROS_PIPELINE.map((f) => {
          const count = items.filter((o) => f.match(o) && !o.teste).length;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={filtro === f.id}
              onClick={() => setFiltro(f.id)}
            >
              {f.label}
              <span className="contagem num">{count}</span>
            </button>
          );
        })}
      </div>
      <p className="pequeno bloco-corpo" style={{ paddingBottom: 0 }}>
        <strong style={{ color: "var(--texto)" }}>
          {semTeste} {semTeste === 1 ? "proposta" : "propostas"} · {atual.label}.
        </strong>{" "}
        {atual.nota}
      </p>

      {adding && (
        <div className="item">
          <OpportunityForm
            submitLabel="Adicionar"
            busy={busy === "opp-add"}
            platforms={MAIN_PLATFORMS}
            onCancel={() => setAdding(false)}
            onSubmit={async (v) => {
              if (await run("opp-add", "addOpportunity", v)) setAdding(false);
            }}
          />
        </div>
      )}

      <div className="filtros">
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span className="campo-rotulo">Buscar cartão</span>
          <input
            className="campo"
            type="search"
            placeholder="Parte do título ou da plataforma"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span className="campo-rotulo">Plataforma</span>
          <select className="campo" value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="todas">Todas</option>
            {MAIN_PLATFORMS.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </label>
      </div>

      {visible.length === 0 ? (
        <Empty>{busca ? `Nenhum cartão com "${busca}" nesse filtro.` : atual.vazio}</Empty>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {visible.map((o) =>
            o.stage === "aguardando_decisao" ? (
              <CartaoDecisao key={o.id} o={o} novosIds={novosIds} busy={busy} run={run} />
            ) : (
              <CartaoPipeline
                key={o.id}
                o={o}
                mostrarPorque={filtro === "pendentes"}
                busy={busy}
                run={run}
              />
            ),
          )}
        </ul>
      )}
    </Bloco>
  );
}

/**
 * Serviço do dono do painel para o modelo de resposta: o texto
 * é genérico; sem isto preenchido, o serviço aparece entre colchetes no texto.
 */
function ServicoDoModelo({ servico, onSaved }: { servico: CamposDoServico; onSaved: () => Promise<void> }) {
  const [campos, setCampos] = useState<CamposDoServico>(servico);
  const [estado, setEstado] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  // O que chega do servidor só preenche o formulário se a pessoa não mexeu nele desde o último guardar:
  // assim uma releitura nunca apaga o que ela está digitando.
  const [mexeu, setMexeu] = useState(false);
  const [ultimo, setUltimo] = useState(servico);
  if (JSON.stringify(servico) !== JSON.stringify(ultimo)) {
    setUltimo(servico);
    if (!mexeu && !salvando) setCampos(servico);
  }
  const campo = { display: "flex", flexDirection: "column", gap: 4 } as const;
  return (
    <Bloco id="t-modelo-resposta" title="Modelo de resposta ao cliente">
      <form
        className="bloco-corpo"
        style={{ display: "grid", gap: 12 }}
        onSubmit={async (e) => {
          e.preventDefault();
          setSalvando(true);
          setEstado(null);
          try {
            await api.setModeloResposta({
              servico: campos.servico.trim(),
              entrega: campos.entrega.trim(),
              pagamento: campos.pagamento.trim(),
              proximoPasso: campos.proximoPasso.trim(),
            });
            setMexeu(false);
            await onSaved();
            setEstado("Guardado. Vale para o modelo de todos os cartões que responderam.");
          } catch (err) {
            setEstado(err instanceof Error ? err.message : "Não consegui guardar. Tenta de novo.");
          } finally {
            setSalvando(false);
          }
        }}
      >
        <p className="pequeno">
          Quando um cliente responde, o cartão mostra um texto pronto para copiar. Aqui vai o teu serviço; nome, valor e
          prazos tu preenche no cartão. Nada é enviado daqui.
        </p>
        {CAMPOS_DO_SERVICO.map((c) => (
          <label key={c.chave} style={campo}>
            <span className="campo-rotulo">{c.campo}</span>
            <input
              className="campo"
              autoComplete="off"
              placeholder={c.exemplo}
              maxLength={LIMITE_DO_SERVICO[c.chave]}
              value={campos[c.chave]}
              onChange={(e) => {
                setMexeu(true);
                setCampos((atual) => ({ ...atual, [c.chave]: e.target.value }));
              }}
            />
          </label>
        ))}
        {estado && <p className="pequeno" role="status">{estado}</p>}
        <button className="btn btn-secundario" disabled={salvando}>
          {salvando ? "Guardando" : "Guardar serviço"}
        </button>
      </form>
    </Bloco>
  );
}

/** Mesmos limites do servidor (modeloRespostaSchema em server/src/actions.ts). */
const LIMITE_DO_SERVICO: Record<keyof CamposDoServico, number> = { servico: 200, entrega: 400, pagamento: 200, proximoPasso: 300 };

/** O que foi digitado em cada cartão fica aqui pelo id: Editar e Cancelar ou a releitura não apagam. */
const camposDosCartoes = new Map<string, CamposDoCartao>();

/**
 * Modelo de resposta quando o cliente responde (genérico): nome, valor e prazos no cartão; o serviço vem da Configuração. Nada é enviado daqui.
 */
function ModeloDeResposta({ o }: { o: Opportunity }) {
  const servico = useContext(ServicoDaTela);
  const [campos, setCampos] = useState<CamposDoCartao>(() => camposDosCartoes.get(o.id) ?? CARTAO_VAZIO);
  // Guarda o texto copiado: se o texto mudar depois (até pelo serviço guardado), o aviso some sozinho.
  const [copiou, setCopiou] = useState<{ texto: string; ok: boolean } | null>(null);
  const todos = { ...servico, ...campos };
  const texto = preencherModelo(todos);
  const faltam = camposQueFaltam(todos);
  const aviso = copiou && copiou.texto === texto ? copiou : null;
  const faltaServico = CAMPOS_DO_SERVICO.some((c) => limparCampo(c.chave, servico[c.chave]) === "");
  const mudar = (chave: CampoDoCartao, valor: string) => {
    setCampos((c) => {
      const novos = { ...c, [chave]: valor };
      camposDosCartoes.set(o.id, novos);
      return novos;
    });
  };
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiou({ texto, ok: true });
    } catch {
      setCopiou({ texto, ok: false });
    }
  };
  return (
    <div className="rascunho modelo-resposta" role="group" aria-label={`Modelo de resposta: ${o.title}`} style={{ marginTop: 12 }}>
      <span className="quem">Modelo de resposta</span>
      <p className="pequeno">O cliente respondeu. Preencha os campos e copie o texto: nada sai do painel.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8, marginTop: 8 }}>
        {CAMPOS_DO_CARTAO.map((c) => (
          <label key={c.chave} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span className="campo-rotulo">{c.campo}</span>
            <input className="campo" autoComplete="off" aria-label={`${c.campo}: ${o.title}`} placeholder={c.exemplo} value={campos[c.chave]} onChange={(e) => mudar(c.chave, e.target.value)} />
          </label>
        ))}
      </div>
      {faltaServico && (
        <p className="pequeno" style={{ marginTop: 8 }}>
          O teu serviço ainda não está completo: preencha em <a href="#t-modelo-resposta" style={{ color: "var(--azul-texto)" }}>Modelo de resposta ao cliente</a>.
        </p>
      )}
      <label style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
        <span className="campo-rotulo">Texto pronto</span>
        <textarea className="campo" readOnly rows={12} value={texto} aria-label={`Texto pronto: ${o.title}`} />
      </label>
      {faltam.length > 0 && <p className="pequeno" id={`modelo-falta-${o.id}`}>Falta preencher: {faltam.join(", ")}.</p>}
      <div className="acoes" style={{ marginTop: 8 }}>
        <button type="button" className="btn btn-secundario btn-pequeno" aria-label={`Copiar texto: ${o.title}`} aria-describedby={faltam.length > 0 ? `modelo-falta-${o.id}` : undefined} disabled={faltam.length > 0} onClick={copiar}>
          Copiar texto
        </button>
      </div>
      <p className="pequeno" role="status">
        {aviso?.ok ? "Texto copiado. Confira antes de mandar." : aviso ? "Não deu para copiar. Selecione o texto e copie à mão." : ""}
      </p>
    </div>
  );
}

/** Cartão compacto das etapas já decididas (pendente, enviada, resposta...). */
function CartaoPipeline({
  o,
  mostrarPorque,
  busy,
  run,
}: {
  o: Opportunity;
  mostrarPorque: boolean;
  busy: string | null;
  run: RunFn;
}) {
  const [editing, setEditing] = useState(false);
  const [schedule, setSchedule] = useState<string | null>(null);
  const next = NEXT_STAGE[o.stage];
  return (
      <li key={o.id} className="linha">
        {editing ? (
          <OpportunityForm
            initial={o}
            submitLabel="Salvar"
            busy={busy === `upd-${o.id}`}
            platforms={MAIN_PLATFORMS}
            onCancel={() => setEditing(false)}
            onDelete={() => run(`del-${o.id}`, "deleteOpportunity", { id: o.id })}
            onSubmit={async (v) => {
              if (await run(`upd-${o.id}`, "updateOpportunity", { id: o.id, ...v })) setEditing(false);
            }}
          />
        ) : (
          <div>
            <p style={{ fontWeight: 600, lineHeight: 1.4 }}>{o.title}</p>
            <div className="chips">
              {o.teste && <span className="chip chip-forte">Teste: nada é enviado</span>}
              {o.score != null ? (
                <span className="chip chip-forte num">Nota {o.score} de 10</span>
              ) : (
                <span className="chip">Sem nota</span>
              )}
              <span className="chip">{rotuloPlataforma(o.platform)}</span>
              {o.value !== null && <span className="chip num">{brl(o.value)}</span>}
            </div>
            {/* Uma frase só diz se já saiu ou ainda não. Na aba
                Pendentes, no lugar dela vai o porquê de ainda
                não ter saído. */}
            {mostrarPorque ? (
              <div
                className={`veredito situacao ${o.send_status === "erro" ? "veredito-alerta" : "veredito-espera"}`}
                role="status"
              >
                <strong>Por que está pendente:</strong>
                <span>{porquePendente(o)}</span>
              </div>
            ) : (
              <SituacaoBanner o={o} />
            )}
            {/* Próximo passo guardado só aparece quando a proposta
                já saiu e houve resposta: antes disso ele pode estar
                velho ("aguardando aprovação") e brigar com o aviso. */}
            {o.next_step && (REPLIED.includes(o.stage) || o.stage === "sem_resposta") && (
              <p style={{ marginTop: 12 }}>
                <strong>O que fazer agora:</strong> {proximoSimples(o)}
              </p>
            )}
            {(o.check_url || o.source_url) && (
              <p style={{ marginTop: 8 }}>
                <a
                  href={o.check_url || o.source_url || undefined}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--azul-texto)", fontWeight: 600, fontSize: 13 }}
                >
                  {o.check_label || `Abrir o projeto no ${o.platform}`}
                </a>
              </p>
            )}
            {o.proposal_text && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>Rascunho da proposta</summary>
                <p className="rascunho" style={{ whiteSpace: "pre-wrap" }}>{o.proposal_text}</p>
              </details>
            )}
            {o.stage === "respondeu" && <ModeloDeResposta o={o} />}
            {/* Nota do fluxo e próximo passo antigo ficam
                escondidos: são registro, não a resposta de
                "foi enviada ou não". */}
            {((o.workflow_note && o.workflow_note !== "Análise pronta. Se aprovar, clica em Aprovar e preparar.") ||
              (o.next_step && !REPLIED.includes(o.stage) && o.stage !== "sem_resposta")) && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13, color: "var(--texto-2)" }}>
                  Detalhes do registro
                </summary>
                {o.workflow_note && o.workflow_note !== "Análise pronta. Se aprovar, clica em Aprovar e preparar." && (
                  <p className="pequeno" style={{ marginTop: 8 }}>{o.workflow_note}</p>
                )}
                {o.next_step && !REPLIED.includes(o.stage) && o.stage !== "sem_resposta" && (
                  <p className="pequeno" style={{ marginTop: 4 }}>Anotado antes: {o.next_step}</p>
                )}
              </details>
            )}
            <div className="acoes" style={{ marginTop: 16, alignItems: "flex-end" }}>
              {/* Pronta e ainda não enviada: os dois caminhos de
                  envio ficam no próprio cartão, sem depender do chat.
                  Agendada também mostra, pra enviar antes ou mudar
                  o horário; preparando/enviando há mais de 20 min
                  é envio travado e ganha os botões de novo. */}
              {o.stage === "proposta_preparada" && liberacaoFutura(o) && (
                <p className="pequeno" style={{ marginTop: 12 }}>
                  Liberação real: <strong className="num">{scheduledLabelCurto(liberacaoFutura(o))}</strong>.
                  Enviar agora agenda pra essa hora, porque antes a plataforma não deixa.
                </p>
              )}
              {o.stage === "proposta_preparada" &&
                (o.send_status === "erro" ||
                  o.send_status === "aguardando_nuvem" ||
                  o.send_status === "aguardando_chrome" ||
                  o.send_status === "agendado" ||
                  !o.send_status ||
                  o.send_status === "nao_agendado" ||
                  ((o.send_status === "preparando" || o.send_status === "enviando") &&
                    (!o.updated_at ||
                      Date.now() - Date.parse(o.updated_at) > 20 * 60 * 1000))) && (
                  <>
                    <button
                      className="btn btn-primario btn-pequeno"
                      disabled={busy !== null}
                      onClick={() => run(`ok-${o.id}`, "approveAndPrepare", { id: o.id, mode: "agora", scheduledFor: null })}
                    >
                      {busy === `ok-${o.id}`
                        ? "Tentando enviar"
                        : liberacaoFutura(o)
                          ? "Agendar pra liberação"
                          : "Enviar agora"}
                    </button>
                    <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <span className="campo-rotulo">
                        {o.send_status === "agendado"
                          ? "Ou muda o dia e a hora"
                          : liberacaoFutura(o)
                            ? "Agenda (começa na liberação real)"
                            : "Ou escolhe dia e hora"}
                      </span>
                      <input
                        className="campo num"
                        type="datetime-local"
                        aria-label={`Data e hora do envio de ${o.title}`}
                        value={schedule ?? defaultSchedule(o)}
                        onChange={(e) => setSchedule(e.target.value)}
                      />
                    </label>
                    <button
                      className="btn btn-secundario btn-pequeno"
                      disabled={busy !== null || !(schedule ?? defaultSchedule(o))}
                      onClick={() =>
                        run(`ag-${o.id}`, "approveAndPrepare", {
                          id: o.id,
                          mode: "agendar",
                          scheduledFor: schedule ?? defaultSchedule(o),
                        })
                      }
                    >
                      {busy === `ag-${o.id}`
                        ? "Agendando"
                        : o.send_status === "agendado"
                          ? "Mudar horário"
                          : "Agendar envio"}
                    </button>
                  </>
                )}
              {next && NEXT_LABEL[o.stage] && (
                <button
                  className="btn btn-discreto btn-pequeno"
                  disabled={busy !== null}
                  onClick={() => run(`st-${o.id}`, "setStage", { id: o.id, stage: next })}
                >
                  {busy === `st-${o.id}` ? "Marcando" : NEXT_LABEL[o.stage]}
                </button>
              )}
              <button className="btn btn-discreto btn-pequeno" onClick={() => setEditing(true)}>Editar</button>
            </div>
          </div>
        )}
      </li>
  );
}

const KIND_LABEL: Record<ActivityKind, string> = {
  prospectado: "Prospectados",
  convite: "Convites",
  resposta: "Respostas",
  aquecimento: "Aquecimento (novas)",
  proposta: "Propostas (só registro)",
  outro: "Outro",
};

function ActivityForm({
  activities,
  busy,
  run,
  platforms,
  kinds,
  id = "t-atividade",
  title = "Registrar atividade do dia",
  notePlaceholder = "Ex.: convites enviados, sem nome de lead",
  hint = "Proposta conta só pelo pipeline, para não contar duas vezes.",
}: {
  activities: ActivityLog[];
  busy: string | null;
  run: RunFn;
  /** Plataformas e tipos da aba atual: registro de Instagram não cai nos freelas. */
  platforms: string[];
  kinds: ActivityKind[];
  id?: string;
  title?: string;
  notePlaceholder?: string;
  hint?: string;
}) {
  const [platform, setPlatform] = useState<string>(platforms[0] ?? "Outro");
  const [kind, setKind] = useState<ActivityKind>(kinds[0] ?? "outro");
  const [quantity, setQuantity] = useState("1");
  const [note, setNote] = useState("");
  const today = todayISO();
  const todays = activities.filter((a) => a.date === today);
  const campo = { display: "flex", flexDirection: "column", gap: 4 } as const;

  return (
    <Bloco id={id} title={title}>
      <form
        className="bloco-corpo"
        style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}
        onSubmit={async (e) => {
          e.preventDefault();
          const q = Math.max(0, Math.floor(Number(quantity)));
          if (!q) return;
          if (await run("act-add", "logActivity", { date: today, platform, kind, quantity: q, note: note.trim() || null })) {
            setQuantity("1");
            setNote("");
          }
        }}
      >
        <label style={campo}>
          <span className="campo-rotulo">Plataforma</span>
          <select className="campo" value={platform} onChange={(e) => setPlatform(e.target.value)}>
            {platforms.map((p) => <option key={p} value={p}>{rotuloPlataforma(p)}</option>)}
          </select>
        </label>
        <label style={campo}>
          <span className="campo-rotulo">O quê</span>
          <select className="campo" value={kind} onChange={(e) => setKind(e.target.value as ActivityKind)}>
            {kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </label>
        <label style={campo}>
          <span className="campo-rotulo">Quantidade</span>
          <input className="campo num" {...FIELDS.logActivity.prospected} inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </label>
        <label style={{ ...campo, gridColumn: "1 / -1" }}>
          <span className="campo-rotulo">Nota (sem nome de lead)</span>
          <input className="campo" {...FIELDS.logActivity.notes} required={false} placeholder={notePlaceholder} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="pequeno" style={{ gridColumn: "1 / -1" }}>{hint}</p>
        <div style={{ gridColumn: "1 / -1" }}>
          <button className="btn btn-primario" style={{ width: "100%" }} disabled={busy !== null}>{busy === "act-add" ? "Registrando" : "Registrar"}</button>
        </div>
      </form>

      {todays.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, borderTop: "1px solid var(--borda)" }}>
          {todays.map((a) => (
            <li key={a.id} className="linha" style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span className="num" style={{ width: 32, textAlign: "right", fontWeight: 600 }}>{a.quantity}</span>
              <span style={{ minWidth: 0, flex: 1 }}>
                {KIND_LABEL[a.kind]} <span className="pequeno">· {rotuloCurto(a.platform)}</span>
                {a.note && <span className="pequeno" style={{ display: "block" }}>{a.note}</span>}
              </span>
              <button className="btn btn-discreto btn-pequeno" aria-label="Apagar atividade" disabled={busy !== null} onClick={() => run(`ad-${a.id}`, "deleteActivity", { id: a.id })}>
                Apagar
              </button>
            </li>
          ))}
        </ul>
      )}
    </Bloco>
  );
}

/* ------------------------------------------------------------------ */
/* Aba Instagram: aquecimento, respostas e próximos passos             */
/* ------------------------------------------------------------------ */

/**
 * Aba separada do Instagram. Dois perfis com papéis
 * diferentes, meta de aquecimento de 10 novas/dia/conta, respostas e
 * conversas com próximo passo. Nada daqui entra na taxa dos freelas, e
 * nenhum botão envia DM: aprovar continua só preparando.
 */
function InstagramTab({
  config,
  m,
  opportunities,
  tasks,
  activities,
  busy,
  run,
}: {
  config: PanelConfig;
  m: InstagramMetrics;
  opportunities: Opportunity[];
  tasks: DayTask[];
  activities: ActivityLog[];
  busy: string | null;
  run: RunFn;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const hoje = shortDate(todayISO());
  const conversas = opportunities.filter((o) => o.stage !== "descartado");
  const handleDe = (platform: string) => arrobaDaVaga(platform, config);
  const porPerfil = m.profiles
    .map((p) => `${p.hojeNovas} no ${handleDe(p.platform)}`)
    .join(" · ");
  const respostasPorPerfil = m.profiles
    .map((p) => `${p.respostas} no ${handleDe(p.platform)}`)
    .join(" · ");

  return (
    <>
      <section aria-label="Placar do Instagram" className="numeros">
        <div className="numero">
          <p className="rotulo">Aquecimento hoje</p>
          <p className="valor">{m.hojeNovas}</p>
          <p className="nota num">{porPerfil} · {hoje}</p>
        </div>
        <div className="numero">
          <p className="rotulo">Respostas</p>
          <p className="valor">{m.respostas}</p>
          <p className="nota num">{respostasPorPerfil}</p>
        </div>
        <div className="numero">
          <p className="rotulo">Conversas abertas</p>
          <p className="valor">{m.conversas}</p>
          <p className="nota">com próximo passo abaixo</p>
        </div>
      </section>

      <section aria-label="Perfis" className="perfis">
        {m.profiles.map((p) => {
          const meta = 10;
          const pct = Math.min(100, Math.round((p.hojeNovas / meta) * 100));
          const feitoHoje = p.tarefasHoje > 0 && p.tarefasFeitasHoje === p.tarefasHoje;
          return (
            <article key={p.platform} className="bloco perfil">
              <div className="bloco-cabeca">
                <h2>{handleDe(p.platform)}</h2>
                <span className="lado num">{p.hojeNovas}/{meta} hoje</span>
              </div>
              <div className="bloco-corpo">
                <p className="pequeno">{p.papel}</p>
                <div
                  className="barra"
                  style={{ marginTop: 12 }}
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`Aquecimento de hoje no ${handleDe(p.platform)}`}
                >
                  <span className={pct >= 100 ? "verde" : "azul"} style={{ width: `${pct}%` }} />
                </div>
                <ul className="detalhes">
                  <li>
                    <p className="num">
                      <strong>{p.hojeNovas}</strong> novas no aquecimento hoje ({hoje}) ·{" "}
                      <strong>{p.hojeRespostas}</strong>{" "}
                      {p.hojeRespostas === 1 ? "resposta hoje" : "respostas hoje"}
                    </p>
                    <p className="pequeno num">
                      {p.respostas} {p.respostas === 1 ? "resposta registrada" : "respostas registradas"} no
                      total · {p.conversas} {p.conversas === 1 ? "conversa aberta" : "conversas abertas"}
                    </p>
                  </li>
                  <li>
                    <p>
                      {feitoHoje
                        ? "Aquecimento de hoje feito. Amanhã: 10 novas, pelo conteúdo, sem padrão robotizado."
                        : p.tarefasHoje > 0
                          ? "Aquecimento de hoje ainda aberto: 10 novas, pelo conteúdo, sem padrão robotizado."
                          : "Sem tarefa de aquecimento registrada para hoje. Rotina: 10 novas por dia, pelo conteúdo, sem padrão robotizado."}
                    </p>
                    {p.ultimaNota && (
                      <p className="pequeno">
                        Último registro: {p.ultimaNota}
                        {p.ultimaData && <> ({shortDate(p.ultimaData)})</>}
                      </p>
                    )}
                  </li>
                </ul>
              </div>
            </article>
          );
        })}
      </section>

      <div className="grade" style={{ marginTop: 24 }}>
        <div className="coluna">
          <Bloco
            id="t-ig-conversas"
            title="Respostas e conversas"
            aside={<span className="lado">{conversas.length} {conversas.length === 1 ? "conversa" : "conversas"}</span>}
          >
            {conversas.length === 0 ? (
              <Empty>Nenhuma conversa registrada nos dois perfis ainda.</Empty>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {conversas.map((o) => (
                  <li key={o.id} className="item">
                    {editing === o.id ? (
                      <OpportunityForm
                        initial={o}
                        submitLabel="Salvar"
                        busy={busy === `upd-${o.id}`}
                        platforms={[...INSTAGRAM_PLATFORMS]}
                        onCancel={() => setEditing(null)}
                        onSubmit={async (v) => {
                          if (await run(`upd-${o.id}`, "updateOpportunity", { id: o.id, ...v })) setEditing(null);
                        }}
                      />
                    ) : (
                      <>
                        <h3>{o.title}</h3>
                        <div className="chips">
                          {o.teste && <span className="chip chip-forte">Teste: nada é enviado</span>}
                          <StageChip stage={o.stage} />
                          <span className="chip">{rotuloPlataforma(o.platform)}</span>
                        </div>
                        {o.muse_note && (
                          <p className="rascunho">
                            <span className="quem">O que aconteceu</span>
                            {o.muse_note}
                          </p>
                        )}
                        {o.next_step && (
                          <p style={{ marginTop: 16 }}>
                            <strong>O que fazer agora:</strong> {o.next_step}
                          </p>
                        )}
                        <div className="acoes" style={{ marginTop: 16 }}>
                          <button className="btn btn-discreto" disabled={busy !== null} onClick={() => setEditing(o.id)}>
                            Editar
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p className="regra bloco-corpo">
              <InfoIcon />
              Nada é enviado sem você. Esta aba só registra e prepara.
            </p>
          </Bloco>

          <Bloco id="t-ig-historico" title="Histórico por dia e perfil">
            {m.history.length === 0 ? (
              <Empty>Sem atividade de Instagram registrada ainda.</Empty>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {m.history.map((h) => (
                  <li key={`${h.date}|${h.platform}`} className="linha">
                    <div className="detalhe-cabeca">
                      <strong>{handleDe(h.platform)}</strong>
                      <span className="pequeno num">{shortDate(h.date)}</span>
                    </div>
                    <p className="pequeno num" style={{ marginTop: 4 }}>
                      {h.novas} novas no aquecimento · {h.respostas}{" "}
                      {h.respostas === 1 ? "resposta" : "respostas"}
                    </p>
                    {h.note && <p className="pequeno" style={{ marginTop: 4 }}>{h.note}</p>}
                  </li>
                ))}
              </ul>
            )}
          </Bloco>
        </div>

        <div className="coluna">
          <Tasks
            tasks={tasks}
            busy={busy}
            run={run}
            platformOptions={[...INSTAGRAM_PLATFORMS]}
            id="t-ig-hoje"
            title="Trabalho de hoje no Instagram"
          />
          <ActivityForm
            activities={activities}
            busy={busy}
            run={run}
            platforms={[...INSTAGRAM_PLATFORMS]}
            kinds={["aquecimento", "resposta", "outro"]}
            id="t-ig-atividade"
            title="Registrar atividade do Instagram"
            notePlaceholder="Ex.: resposta ao story, sem nome de lead"
            hint="Aquecimento e resposta ficam nesta aba, fora da taxa dos freelas."
          />
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Peças pequenas                                                      */
/* ------------------------------------------------------------------ */

type OppInput = { title: string; platform: string; stage: Stage; value: number | null; muse_note: string | null; next_step: string | null; verdict: string; good_points: string; bad_points: string; analise: { bom: string; ruim: string; conclusao: string }; check_label: string; check_url: string | null; score: number | null; nota_motivo: string; rascunho: string; liberacao_em: string | null };

function OpportunityForm({
  initial,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
  onDelete,
  platforms = [...PLATFORMS],
}: {
  initial?: Opportunity;
  submitLabel: string;
  busy: boolean;
  onSubmit: (v: OppInput) => void | Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
  /** Plataformas da aba atual: freela não vira Instagram na edição, e vice-versa. */
  platforms?: string[];
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [platform, setPlatform] = useState(initial?.platform ?? platforms[0] ?? "Outro");
  const [stage, setStage] = useState<Stage>(initial?.stage ?? "aguardando_decisao");
  const [value, setValue] = useState(initial?.value?.toString() ?? "");
  const [note, setNote] = useState(initial?.muse_note ?? "");
  const [next, setNext] = useState(initial?.next_step ?? "");
  const [verdict, setVerdict] = useState(initial?.verdict ?? "");
  const [goodPoints, setGoodPoints] = useState(initial?.good_points ?? "");
  const [badPoints, setBadPoints] = useState(initial?.bad_points ?? "");
  const [checkLabel, setCheckLabel] = useState(initial?.check_label ?? "");
  const [checkUrl, setCheckUrl] = useState(initial?.check_url ?? "");
  const [score, setScore] = useState(initial?.score?.toString() ?? "");
  const [notaMotivo, setNotaMotivo] = useState(initial?.nota_motivo ?? "");
  const [rascunho, setRascunho] = useState(initial?.rascunho ?? initial?.proposal_text ?? "");
  const [liberacao, setLiberacao] = useState(initial?.liberacao_em?.slice(0, 16) ?? "");
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Conversa de Instagram não entra na lista de propostas e não leva nota.
  const semNota = platforms.every((p) => isInstagram(p));
  const campo = { display: "flex", flexDirection: "column", gap: 4 } as const;
  const largo = { ...campo, gridColumn: "1 / -1" };
  return (
    <form
      style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) {
          setFormError("Dá um título pra oportunidade.");
          return;
        }
        const nota = numOrNull(score);
        if (!semNota) {
          if (nota === null || nota < 0 || nota > 10) {
            setFormError("Cartão não entra sem nota: dá uma nota de 0 a 10.");
            return;
          }
          if (!notaMotivo.trim()) {
            setFormError("Escreve o motivo da nota em palavras simples.");
            return;
          }
          if (stage === "aguardando_decisao" && nota >= 7 && !rascunho.trim()) {
            setFormError(
              "Nota 7 ou mais já entra com o rascunho da proposta escrito citando algo do pedido. Salvar o rascunho não envia nada.",
            );
            return;
          }
        }
        setFormError(null);
        void onSubmit({ title: title.trim(), platform, stage, value: numOrNull(value), muse_note: note.trim() || null, next_step: next.trim() || null, verdict, good_points: goodPoints.trim(), bad_points: badPoints.trim(), analise: { bom: goodPoints.trim(), ruim: badPoints.trim(), conclusao: note.trim() }, check_label: checkLabel.trim(), check_url: checkUrl.trim() || null, score: semNota ? (initial?.score ?? null) : nota, nota_motivo: notaMotivo.trim(), rascunho: rascunho.trim(), liberacao_em: liberacao || null });
      }}
    >
      <label style={largo}>
        <span className="campo-rotulo">Projeto ou vaga (sem nome de pessoa)</span>
        <input className="campo" {...FIELDS.addOpportunity.title} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label style={campo}>
        <span className="campo-rotulo">Plataforma</span>
        <select className="campo" value={platform} onChange={(e) => setPlatform(e.target.value)}>
          {platforms.map((p) => <option key={p} value={p}>{rotuloPlataforma(p)}</option>)}
        </select>
      </label>
      <label style={campo}>
        <span className="campo-rotulo">Etapa</span>
        <select className="campo" value={stage} onChange={(e) => setStage(e.target.value as Stage)}>
          {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
        </select>
      </label>
      <label style={campo}>
        <span className="campo-rotulo">Valor (R$)</span>
        <input className="campo num" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      <label style={campo}>
        <span className="campo-rotulo">Vale a pena?</span>
        <select className="campo" value={verdict} onChange={(e) => setVerdict(e.target.value)}>
          <option value="">Ainda sem análise</option>
          <option value="propor">Vale a pena propor</option>
          <option value="conferir_antes">Não aprova ainda, falta conferir</option>
          <option value="nao_propor">Não vale a pena</option>
        </select>
      </label>
      {!semNota && (
        <>
          <label style={campo}>
            <span className="campo-rotulo">Nota de 0 a 10 (obrigatória)</span>
            <input
              className="campo num"
              type="number"
              min={0}
              max={10}
              step={1}
              inputMode="numeric"
              value={score}
              onChange={(e) => setScore(e.target.value)}
            />
          </label>
          <label style={largo}>
            <span className="campo-rotulo">Motivo da nota (obrigatório, palavras simples)</span>
            <textarea
              className="campo"
              {...FIELDS.addOpportunity.nota_motivo}
              required={false}
              placeholder="Ex.: Nota 8 porque já fizemos trabalho parecido e ele disse quanto quer pagar; só perde ponto porque já tem 12 propostas."
              value={notaMotivo}
              onChange={(e) => setNotaMotivo(e.target.value)}
            />
          </label>
          <label style={largo}>
            <span className="campo-rotulo">
              Rascunho da proposta (nota 7+ aguardando: obrigatório, citando algo do pedido;
              salvar não envia)
            </span>
            <textarea
              className="campo"
              style={{ minHeight: 140 }}
              {...FIELDS.addOpportunity.rascunho}
              required={false}
              value={rascunho}
              onChange={(e) => setRascunho(e.target.value)}
            />
          </label>
        </>
      )}
      <label style={campo}>
        <span className="campo-rotulo">O que fazer agora (uma frase)</span>
        <input className="campo" {...FIELDS.addOpportunity.nextAction} required={false} value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      <label style={largo}>
        <span className="campo-rotulo">Resumo simples (o que é e a conclusão, frases curtas)</span>
        <textarea className="campo" {...FIELDS.addOpportunity.analise.conclusao} required={false} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <label style={largo}>
        <span className="campo-rotulo">O que está a favor (um motivo por linha)</span>
        <textarea className="campo" {...FIELDS.addOpportunity.analise.bom} required={false} placeholder={"Ex.: Já fizemos trabalho parecido, dá pra mostrar exemplo.\nEle disse quanto quer pagar: R$ 1.500."} value={goodPoints} onChange={(e) => setGoodPoints(e.target.value)} />
      </label>
      <label style={largo}>
        <span className="campo-rotulo">O que está contra (um motivo por linha)</span>
        <textarea className="campo" {...FIELDS.addOpportunity.analise.ruim} required={false} placeholder={"Ex.: Já tem 37 pessoas disputando.\nEle não disse quanto quer pagar."} value={badPoints} onChange={(e) => setBadPoints(e.target.value)} />
      </label>
      <label style={campo}>
        <span className="campo-rotulo">O que conferir, se faltar algo</span>
        <input className="campo" {...FIELDS.addOpportunity.checkLabel} required={false} placeholder="Ex.: abrir o link e ver se é a clínica" value={checkLabel} onChange={(e) => setCheckLabel(e.target.value)} />
      </label>
      {!semNota && (
        <label style={campo}>
          <span className="campo-rotulo">
            Liberação real do envio (só se a plataforma mostrou dia e hora; vazio = já liberou ou
            ainda não conferido)
          </span>
          <input
            className="campo num"
            type="datetime-local"
            aria-label="Liberação real do envio"
            value={liberacao}
            onChange={(e) => setLiberacao(e.target.value)}
          />
        </label>
      )}
      <label style={campo}>
        <span className="campo-rotulo">Link direto pra conferir</span>
        <input className="campo" {...FIELDS.addOpportunity.checkUrl} required={false} placeholder="https://…" value={checkUrl} onChange={(e) => setCheckUrl(e.target.value)} />
      </label>
      {formError && (
        <p role="alert" style={{ gridColumn: "1 / -1", color: "var(--erro)", fontSize: 13 }}>
          {formError}
        </p>
      )}
      <div className="acoes" style={{ gridColumn: "1 / -1", alignItems: "center" }}>
        <button className="btn btn-primario" disabled={busy}>{busy ? "Salvando" : submitLabel}</button>
        <button type="button" className="btn btn-secundario" onClick={onCancel}>Cancelar</button>
        {onDelete && (
          <button
            type="button"
            className="btn btn-perigo"
            style={{ marginLeft: "auto" }}
            onClick={() => {
              if (confirmingDelete) onDelete();
              else setConfirmingDelete(true);
            }}
          >
            {confirmingDelete ? "Confirmar exclusão" : "Apagar"}
          </button>
        )}
      </div>
    </form>
  );
}

function StageChip({ stage }: { stage: Stage }) {
  const tone = stage === "aguardando_decisao" ? "chip chip-forte" : REPLIED.includes(stage) ? "chip chip-ok" : "chip";
  return <span className={tone}>{STAGE_LABEL[stage]}</span>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="vazio">{children}</p>;
}

function Skeleton() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <div className="numeros">
        {[0, 1, 2].map((i) => <div key={i} className="esqueleto" style={{ height: 112 }} />)}
      </div>
      <div className="grade">
        <div className="esqueleto" style={{ height: 320 }} />
        <div className="esqueleto" style={{ height: 240 }} />
      </div>
    </div>
  );
}

export { App };
