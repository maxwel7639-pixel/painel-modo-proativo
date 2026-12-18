// Checagem sim/não do rascunho: toda correção vira item que passa ou não passa.
import { describe, expect, it } from "bun:test";
import { checarRascunho, liberaAprovar, resumoDaChecagem, tipoDoRascunho, type Respostas } from "./checagem";

const item = (lista: ReturnType<typeof checarRascunho>, id: string) => {
  const it = lista.find((c) => c.id === id);
  if (!it) throw new Error(`sem item ${id}`);
  return it;
};

describe("tipoDoRascunho", () => {
  it("LinkedIn é mensagem (DM); Workana e 99Freelas são proposta", () => {
    expect(tipoDoRascunho("LinkedIn")).toBe("mensagem");
    expect(tipoDoRascunho("linkedin")).toBe("mensagem");
    expect(tipoDoRascunho("Workana")).toBe("proposta");
    expect(tipoDoRascunho("99Freelas")).toBe("proposta");
  });
});

describe("mensagem (DM de prospecção)", () => {
  const BOA = "Oi Ana\n\nVi a vaga de recepção que vocês abriram ontem\n\nMontei uma ferramenta que agenda paciente sozinha, te mando o link?";
  const base = { canal: "LinkedIn", titulo: "Clínica Sorriso", nota: 8, sinais: [{ tipo: "vaga_aberta" as const, data: "2026-12-15", origem: "LinkedIn", texto: "" }], rascunhoEm: "2026-12-16T10:00:00Z", enviadoEm: null };

  it("DM boa passa em tudo que dá para conferir sozinho", () => {
    const l = checarRascunho(BOA, base);
    for (const c of l.filter((c) => c.quem === "painel")) expect([c.id, c.passou]).toEqual([c.id, true]);
  });

  it("travessão, dois pontos e gramática formal não passam, cada um no seu item", () => {
    const l = checarRascunho("Oi Ana\n\nPrezada, segue: a proposta — veja", base);
    expect(item(l, "sem_travessao").passou).toBe(false);
    expect(item(l, "sem_dois_pontos").passou).toBe(false);
    expect(item(l, "sem_formal").passou).toBe(false);
    const soDoisPontos = checarRascunho("Oi Ana\n\nOlha isso: legal?", base);
    expect(item(soDoisPontos, "sem_dois_pontos").passou).toBe(false);
    expect(item(soDoisPontos, "sem_travessao").passou).toBe(true);
    expect(item(soDoisPontos, "sem_formal").passou).toBe(true);
    expect(item(checarRascunho("Oi Ana\n\nVenho por meio desta apresentar?", base), "sem_formal").passou).toBe(false);
  });

  it("palavra que só lembra preço não é preço", () => {
    expect(item(checarRascunho("Oi Ana\n\nVi clientes reais elogiando no Google, te mando o link?", base), "sem_preco").passou).toBe(true);
    expect(item(checarRascunho("Oi Ana\n\nVi que o perfil passou de 2 mil seguidores, te mando o link?", base), "sem_preco").passou).toBe(true);
    expect(item(checarRascunho("Oi Ana\n\nSão 2 mil reais, topa?", base), "sem_preco").passou).toBe(false);
  });

  it("hora e link não contam como dois pontos", () => {
    expect(item(checarRascunho("Oi Ana\n\nVi o post de ontem às 14:30, te mando o link?", base), "sem_dois_pontos").passou).toBe(true);
    expect(item(checarRascunho("Oi Ana\n\nVi https://exemplo.com.br, te mando o link?", base), "sem_dois_pontos").passou).toBe(true);
  });

  it("preço em DM de oferta não passa", () => {
    expect(item(checarRascunho("Oi Ana\n\nO serviço sai por R$ 2.000, topa?", base), "sem_preco").passou).toBe(false);
    expect(item(checarRascunho("Oi Ana\n\nFica 1500 reais, topa?", base), "sem_preco").passou).toBe(false);
  });

  it("tem que terminar com pergunta fácil de uma linha", () => {
    expect(item(checarRascunho("Oi Ana\n\nTe mando o link.", base), "termina_pergunta").passou).toBe(false);
    const longa = "Oi Ana\n\n" + "Você acha que faz sentido ".repeat(8) + "?";
    expect(item(checarRascunho(longa, base), "termina_pergunta").passou).toBe(false);
  });

  it("sinal com data passa; sinal sem data não passa; sem sinal não passa e diz que só combina", () => {
    expect(item(checarRascunho(BOA, base), "sinal").passou).toBe(true);
    expect(item(checarRascunho(BOA, { ...base, sinais: [{ tipo: "vaga_aberta", data: null, origem: "LinkedIn", texto: "" }] }), "sinal").passou).toBe(false);
    const soFit = item(checarRascunho(BOA, { ...base, sinais: [] }), "sinal");
    expect(soFit.passou).toBe(false);
    expect(soFit.detalhe).toMatch(/só combina/i);
  });

  it("o que só a pessoa sabe fica para o dono conferir (sim ou não)", () => {
    const l = checarRascunho(BOA, base);
    for (const id of ["nome_primeira", "uma_ideia", "mao_levantada", "nao_repetiu"]) {
      expect(item(l, id).quem).toBe("dono");
      expect(item(l, id).passou).toBe(null);
    }
  });
});

describe("proposta (plataforma)", () => {
  const BOA =
    "Você pediu o serviço descrito no anúncio, com as três entregas listadas.\n\n" +
    "Faço as três entregas, nada além disso.\n" +
    "Preço fechado de R$ 3.000, entrego em 15 dias.\n" +
    "Depois fica R$ 150 por mês de acompanhamento.\n" +
    "Um trabalho parecido: https://exemplo.com.br/portfolio\n" +
    "Posso começar segunda, fechamos?";
  const base = { canal: "Workana", titulo: "Serviço com três entregas", nota: 8, sinais: [], rascunhoEm: "2026-12-16T10:00:00Z", enviadoEm: null };

  it("proposta boa passa em tudo que dá para conferir sozinho", () => {
    const l = checarRascunho(BOA, base);
    for (const c of l.filter((c) => c.quem === "painel")) expect([c.id, c.passou]).toEqual([c.id, true]);
  });

  it("sem preço ou sem prazo não passa, cada um no seu item", () => {
    const semPreco = checarRascunho(BOA.replace("R$ 3.000, ", "").replace("Depois fica R$ 150 por mês de acompanhamento.\n", ""), base);
    expect(item(semPreco, "preco").passou).toBe(false);
    expect(item(semPreco, "prazo").passou).toBe(true);
    const semPrazo = checarRascunho(BOA.replace(", entrego em 15 dias", ""), base);
    expect(item(semPrazo, "prazo").passou).toBe(false);
    expect(item(semPrazo, "preco").passou).toBe(true);
  });

  it("preço em reais sem R$ vale; 'sem prazo definido' não é prazo", () => {
    const reais = checarRascunho("Você pediu o serviço.\nInvestimento de 1500 reais, prazo de 20 dias.", base);
    expect(item(reais, "preco").passou).toBe(true);
    expect(item(reais, "prazo").passou).toBe(true);
    const semPrazo = checarRascunho("Você pediu o serviço.\nFica R$ 1.500, sem prazo definido.", base);
    expect(item(semPrazo, "preco").passou).toBe(true);
    expect(item(semPrazo, "prazo").passou).toBe(false);
  });

  it("amostra grátis não passa; sem prova nenhuma não passa, cada um no seu item", () => {
    const gratis = checarRascunho(BOA + "\nFaço uma amostra grátis antes.", base);
    expect(item(gratis, "sem_gratis").passou).toBe(false);
    expect(item(gratis, "prova").passou).toBe(true);
    expect(item(checarRascunho(BOA.replace("Um trabalho parecido: https://exemplo.com.br/portfolio\n", ""), base), "prova").passou).toBe(false);
  });

  it("serve para qualquer serviço: nada de mensal, manutenção ou frase de quem vende site", () => {
    const ids = checarRascunho(BOA, base).map((c) => c.id);
    for (const id of ["mensal", "manutencao", "sem_maioria"]) expect(ids).not.toContain(id);
    const semRecorrente = checarRascunho(BOA.replace("Depois fica R$ 150 por mês de acompanhamento.\n", ""), base);
    for (const c of semRecorrente.filter((c) => c.quem === "painel")) expect([c.id, c.passou]).toEqual([c.id, true]);
  });

  it("valor mensal também conta como preço", () => {
    expect(item(checarRascunho("Você pediu o serviço.\nFica R$ 400 por mês, começo em 5 dias.", base), "preco").passou).toBe(true);
  });

  it("nota abaixo de 7 não passa (o dono assume ou não aprova); sem nota também não", () => {
    expect(item(checarRascunho(BOA, { ...base, nota: 6.5 }), "nota").passou).toBe(false);
    expect(item(checarRascunho(BOA, { ...base, nota: null }), "nota").passou).toBe(false);
    expect(item(checarRascunho(BOA, { ...base, nota: 7 }), "nota").passou).toBe(true);
  });

  it("status diz enviada ou ainda não enviada, com data e hora", () => {
    const naoEnviada = item(checarRascunho(BOA, base), "status");
    expect(naoEnviada.passou).toBe(true);
    expect(naoEnviada.detalhe).toMatch(/ainda não enviada/i);
    expect(naoEnviada.detalhe).toMatch(/\d{2}\/\d{2}.*\d{2}:\d{2}/);
    const enviada = item(checarRascunho(BOA, { ...base, enviadoEm: "2026-12-16T12:30:00Z" }), "status");
    expect(enviada.detalhe).toMatch(/^Enviada/);
    expect(item(checarRascunho(BOA, { ...base, rascunhoEm: null }), "status").passou).toBe(false);
  });

  it("primeira linha, escopo e condução ficam para o dono", () => {
    const l = checarRascunho(BOA, base);
    for (const id of ["cita_pedido", "escopo_fechado", "conduz_decisao"]) expect(item(l, id).quem).toBe("dono");
  });
});

describe("cada pergunta confere uma coisa só", () => {
  it("nenhuma pergunta do painel junta duas coisas", () => {
    const dm = checarRascunho("Oi Ana\n\nTe mando o link?", { canal: "LinkedIn", titulo: "x", nota: 8, sinais: [], rascunhoEm: null, enviadoEm: null });
    const prop = checarRascunho("Oi", { canal: "Workana", titulo: "x", nota: 8, sinais: [], rascunhoEm: null, enviadoEm: null });
    for (const c of [...dm, ...prop].filter((c) => c.quem === "painel")) {
      expect(c.pergunta).not.toMatch(/, .* e |\bou\b|\w, sem /);
    }
  });
});

describe("sem sinal só aprova assumindo", () => {
  it("DM sem sinal trava mesmo com tudo sim do dono", () => {
    const l = checarRascunho("Oi Ana\n\nTe mando o link?", { canal: "LinkedIn", titulo: "x", nota: 8, sinais: [], rascunhoEm: null, enviadoEm: null });
    const tudoSim: Respostas = Object.fromEntries(l.filter((c) => c.quem === "dono").map((c) => [c.id, true]));
    expect(resumoDaChecagem(l, tudoSim).falharam.map((c) => c.id)).toEqual(["sinal"]);
    expect(liberaAprovar(l, tudoSim, false)).toBe(false);
    expect(liberaAprovar(l, tudoSim, true)).toBe(true);
  });
});

describe("aprovar só libera com tudo sim ou com a falha assumida pelo dono", () => {
  const l = checarRascunho("Oi Ana\n\nTe mando o link?", { canal: "LinkedIn", titulo: "x", nota: 8, sinais: [{ tipo: "vaga_aberta", data: "2026-12-15", origem: "LinkedIn", texto: "" }], rascunhoEm: null, enviadoEm: null });
  const tudoSim: Respostas = Object.fromEntries(l.filter((c) => c.quem === "dono").map((c) => [c.id, true]));

  it("falta conferir trava", () => {
    expect(liberaAprovar(l, {}, false)).toBe(false);
    expect(resumoDaChecagem(l, {}).pendentes.length).toBe(4);
  });
  it("tudo sim libera sem assumir nada", () => {
    expect(resumoDaChecagem(l, tudoSim).falharam).toEqual([]);
    expect(liberaAprovar(l, tudoSim, false)).toBe(true);
  });
  it("um não trava até o dono assumir", () => {
    const comNao = { ...tudoSim, nao_repetiu: false };
    expect(resumoDaChecagem(l, comNao).falharam.map((c) => c.id)).toEqual(["nao_repetiu"]);
    expect(liberaAprovar(l, comNao, false)).toBe(false);
    expect(liberaAprovar(l, comNao, true)).toBe(true);
  });
});
