// Checagem sim/não do rascunho.
// Pedido vago ("mais vendedor", "menos robô") não serve de instrução final: cada correção vira um item
// que passa ou não passa. O painel confere sozinho o que dá para ler no texto; o resto o dono marca Sim ou Não.
// Aprovar só libera com tudo "sim" ou com as falhas assumidas pelo dono.
// Sinal de compra com data (opcional). Proposta de plataforma não usa.
export type Sinal = { data?: string | null; [campo: string]: unknown };

export type TipoDoRascunho = "mensagem" | "proposta";

export interface ItemDaChecagem {
  id: string;
  pergunta: string;
  quem: "painel" | "dono";
  passou: boolean | null;
  detalhe: string | null;
}

export interface ContextoDaChecagem {
  canal: string;
  titulo: string;
  nota: number | null;
  sinais: Sinal[];
  rascunhoEm: string | null;
  enviadoEm: string | null;
}

export type Respostas = Record<string, boolean>;

export function tipoDoRascunho(canal: string): TipoDoRascunho {
  return canal.trim().toLowerCase() === "linkedin" ? "mensagem" : "proposta";
}

const FORMAL = /\b(prezad[oa]s?|cordialmente|atenciosamente|venho por meio|vossa|senhoria|outrossim)\b/i;
// Preço é R$ ou número seguido de reais. "clientes reais" e "2 mil seguidores" não são preço.
const PRECO = /r\$|\d[\d.,]*\s*(mil\s+)?reais\b/i;
// Prazo é um número de dias, semanas ou meses, ou uma data. A palavra "prazo" sozinha não basta ("sem prazo definido").
const PRAZO = /\b\d+\s*(dias?|semanas?|meses|m[eê]s)\b|\b\d{1,2}\/\d{1,2}\b/i;
const PROVA = /https?:\/\/|\bportf[oó]lio\b|\bcase\b/i;
const GRATIS = /\bgr[aá]tis\b|\bgratuit[oa]\b|\bde gra[cç]a\b/i;

const linhas = (t: string) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

function dataHora(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} às ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const auto = (id: string, pergunta: string, passou: boolean, detalhe: string | null = null): ItemDaChecagem => ({
  id, pergunta, quem: "painel", passou, detalhe,
});
const dono = (id: string, pergunta: string): ItemDaChecagem => ({ id, pergunta, quem: "dono", passou: null, detalhe: null });

function checarMensagem(texto: string, ctx: ContextoDaChecagem): ItemDaChecagem[] {
  const ls = linhas(texto);
  const ultima = ls[ls.length - 1] ?? "";
  const travessao = /[—–]/.test(texto);
  // Link e hora (14:30) não contam como dois pontos.
  const doisPontos = /:/.test(texto.replace(/https?:\/\/\S+/gi, "").replace(/\b\d{1,2}:\d{2}\b/g, ""));
  const formal = FORMAL.test(texto);
  const preco = PRECO.test(texto);

  // Sem sinal a DM só combina com o perfil: não passa, e o dono só aprova assumindo.
  const comData = ctx.sinais.filter((s) => s.data);
  let sinal: ItemDaChecagem;
  if (ctx.sinais.length === 0) {
    sinal = auto("sinal", "O sinal tem data?", false, "Sem sinal: só combina, sem intenção de compra. Só aprove assumindo.");
  } else if (comData.length > 0) {
    const s = [...comData].sort((a, b) => String(b.data).localeCompare(String(a.data)))[0];
    const [a, m, d] = String(s.data).split("-");
    sinal = auto("sinal", "O sinal tem data?", true, `Sinal de ${d}/${m}/${a}.`);
  } else {
    sinal = auto("sinal", "O sinal tem data?", false, "Tem sinal, mas sem data. Confirme a data ou trate como só combina.");
  }

  return [
    dono("nome_primeira", "O nome da pessoa está na primeira caixa?"),
    dono("uma_ideia", "Cada caixa tem uma ideia só?"),
    auto("sem_travessao", "Está sem travessão?", !travessao, travessao ? "Tem travessão." : null),
    auto("sem_dois_pontos", "Está sem dois pontos?", !doisPontos, doisPontos ? "Tem dois pontos." : null),
    auto("sem_formal", "Está sem palavra formal, como prezado?", !formal, formal ? "Tem palavra formal." : null),
    auto("sem_preco", "Está sem preço?", !preco, preco ? "Tem preço. Preço fica para a conversa." : null),
    dono("mao_levantada", "Se a pessoa levantou a mão, recebe a ferramenta direto, sem questionário?"),
    auto(
      "termina_pergunta",
      "Termina com uma pergunta curta?",
      ultima.endsWith("?") && ultima.length <= 120,
      !ultima.endsWith("?") ? "A última linha não é pergunta." : ultima.length > 120 ? "A pergunta final está longa demais." : null,
    ),
    dono("nao_repetiu", "Leu a mensagem anterior e não repetiu nada?"),
    sinal,
  ];
}

function checarProposta(texto: string, ctx: ContextoDaChecagem): ItemDaChecagem[] {
  // Itens genéricos, servem para qualquer serviço. Item próprio do seu serviço entra aqui, com teste.
  const temPreco = PRECO.test(texto);
  const temPrazo = PRAZO.test(texto);
  const gratis = GRATIS.test(texto);
  const prova = PROVA.test(texto);

  // Com rascunho salvo o status sempre tem data e hora; só falha quando o rascunho não tem data.
  let status: ItemDaChecagem;
  if (ctx.enviadoEm) status = auto("status", "O status tem data?", true, `Enviada em ${dataHora(ctx.enviadoEm)}.`);
  else if (ctx.rascunhoEm)
    status = auto("status", "O status tem data?", true, `Ainda não enviada (rascunho de ${dataHora(ctx.rascunhoEm)}).`);
  else status = auto("status", "O status tem data?", false, "Rascunho sem data. Salve o rascunho de novo.");

  return [
    dono("cita_pedido", `A primeira linha cita exatamente o pedido ("${ctx.titulo}")?`),
    dono("escopo_fechado", "O escopo está fechado (o que entra e o que não entra)?"),
    auto("preco", "Tem preço?", temPreco, temPreco ? null : "Falta o preço do projeto."),
    auto("prazo", "Tem prazo?", temPrazo, temPrazo ? null : "Falta o prazo em dias, semanas ou data."),
    auto("prova", "Tem link de um case parecido?", prova, prova ? null : "Falta um link ou case parecido."),
    auto("sem_gratis", "Está sem oferta grátis?", !gratis, gratis ? "Oferece algo grátis. Tire." : null),
    dono("conduz_decisao", "Termina conduzindo para a decisão?"),
    auto(
      "nota",
      "A nota é pelo menos 7?",
      ctx.nota !== null && ctx.nota >= 7,
      ctx.nota === null ? "Sem nota. Só aprove assumindo a decisão." : ctx.nota < 7 ? `Nota ${String(ctx.nota).replace(".", ",")}. Só aprove assumindo a decisão.` : null,
    ),
    status,
  ];
}

export function checarRascunho(texto: string, ctx: ContextoDaChecagem): ItemDaChecagem[] {
  return tipoDoRascunho(ctx.canal) === "mensagem" ? checarMensagem(texto, ctx) : checarProposta(texto, ctx);
}

export function respostaDe(item: ItemDaChecagem, r: Respostas): boolean | null {
  return item.quem === "painel" ? item.passou : r[item.id] ?? null;
}

export function resumoDaChecagem(lista: ItemDaChecagem[], r: Respostas) {
  const passaram = lista.filter((c) => respostaDe(c, r) === true);
  const falharam = lista.filter((c) => respostaDe(c, r) === false);
  const pendentes = lista.filter((c) => respostaDe(c, r) === null);
  return { passaram, falharam, pendentes, total: lista.length };
}

export function liberaAprovar(lista: ItemDaChecagem[], r: Respostas, assumiu: boolean): boolean {
  const { falharam, pendentes } = resumoDaChecagem(lista, r);
  return assumiu || (falharam.length === 0 && pendentes.length === 0);
}
