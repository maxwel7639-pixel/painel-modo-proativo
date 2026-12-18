/**
 * Cartão de teste: aprovar nele nunca chama
 * agente nem envia; cartão de verdade continua chamando. Roda com `bun test`
 * dentro de painel-muse, num banco SQLite em memória com as migrations do
 * Space. O SDK do Space é trocado por um dublê só neste teste.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import * as schema from "./schema";

mock.module("@hatch/space-sdk", () => ({
  z,
  defineAction: (d: unknown) => d,
  // Roda o save de verdade, como o SDK faz quando o agente devolve o resultado.
  finishBackgroundRefresh: async (_ctx: unknown, _key: string, o: { data: unknown; save: (d: unknown) => Promise<unknown> }) => {
    await o.save(o.data);
    return {};
  },
  startBackgroundRefresh: async () => {},
  refreshStatus: async () => ({}),
  refreshStatusSchema: z.any(),
}));

type Handler = { handler: (ctx: unknown, args: unknown) => Promise<any> };
const mod = (await import("./actions")) as unknown as Record<string, unknown>;
const acoes = (mod.Actions ?? mod.default) as Record<string, Handler>;

const REAL = {
  title: "Projeto de verdade",
  platform: "Workana",
  stage: "aguardando_decisao",
  score: 5,
  nota_motivo: "motivo",
  valueMin: null,
  valueMax: null,
  nextAction: "",
  explanation: "",
  dueDate: null,
  sourceUrl: null,
};
const PASTA_MIGRATIONS = join(import.meta.dir, "../../drizzle");
let sqlite: Database;
let tarefas: string[];
let ctx: unknown;
const chamar = (nome: string, args: unknown = {}) => acoes[nome]!.handler(ctx, args);
const cartao = async (id: number) =>
  ((await chamar("getDashboard", { today: "2026-12-16" })).opportunities as any[]).find((o) => o.id === id);

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const f of readdirSync(PASTA_MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    for (const parte of readFileSync(join(PASTA_MIGRATIONS, f), "utf8").split("--> statement-breakpoint")) {
      if (parte.trim()) sqlite.exec(parte);
    }
  }
  const db = drizzle(sqlite, { schema });
  tarefas = [];
  ctx = {
    db: () => db,
    agent: {
      spawnTask: async (mensagem: string) => {
        tarefas.push(mensagem);
        return { ok: true };
      },
    },
    invalidateQueries() {},
  };
});

describe("cartão de teste", () => {
  test("nasce sem link, com texto, marcado como teste", async () => {
    const { id } = await chamar("criarCartaoTeste");
    const o = await cartao(id);
    expect(o.teste).toBe(true);
    expect(o.sourceUrl).toBeNull();
    expect(o.stage).toBe("aguardando_decisao");
    expect(o.rascunho).toBeTruthy();
  });

  test("aprovar e enviar agora não chama agente e marca como enviado de teste", async () => {
    const { id } = await chamar("criarCartaoTeste");
    await chamar("approveAndPrepare", { id, mode: "agora", scheduledFor: null });
    const o = await cartao(id);
    expect(tarefas).toHaveLength(0);
    expect(o.stage).toBe("proposta_enviada");
    expect(o.sendStatus).toBe("enviado");
    expect(o.workflowNote).toStartWith("Teste:");
  });

  test("aprovar e agendar não chama agente, nem na hora marcada", async () => {
    const { id } = await chamar("criarCartaoTeste");
    await chamar("approveAndPrepare", { id, mode: "agendar", scheduledFor: "2030-01-01T09:00" });
    let o = await cartao(id);
    expect(o.sendStatus).toBe("agendado");
    expect(o.workflowNote).toStartWith("Teste:");
    sqlite.prepare("update opportunities set scheduled_for = '2020-01-01T09:00' where id = ?").run(id);
    await chamar("processScheduledSends");
    o = await cartao(id);
    expect(tarefas).toHaveLength(0);
    expect(o.stage).toBe("proposta_enviada");
    expect(o.sendStatus).toBe("enviado");
  });

  test("não pede análise", async () => {
    const { id } = await chamar("criarCartaoTeste");
    await expect(chamar("requestAnalysis", { id })).rejects.toThrow("Cartão de teste");
    expect(tarefas).toHaveLength(0);
  });

  test("cartão de verdade continua chamando o agente ao aprovar", async () => {
    await chamar("criarCartaoTeste");
    const { id } = await chamar("addOpportunity", {
      ...REAL,
    });
    expect((await cartao(id)).teste).toBe(false);
    await chamar("approveAndPrepare", { id, mode: "agora", scheduledFor: null });
    expect(tarefas).toHaveLength(1);
  });

  test("cartão de verdade agendado continua chamando o agente na hora", async () => {
    const { id: teste } = await chamar("criarCartaoTeste");
    await chamar("approveAndPrepare", { id: teste, mode: "agendar", scheduledFor: "2030-01-01T09:00" });
    const { id } = await chamar("addOpportunity", { ...REAL, title: "Projeto agendado" });
    await chamar("updateOpportunity", { id, ...REAL, title: "Projeto agendado", score: 8, nota_motivo: "motivo", rascunho: "Oi, vi teu pedido de loja e posso fazer." });
    await chamar("approveAndPrepare", { id, mode: "agendar", scheduledFor: "2030-01-01T09:00" });
    sqlite.prepare("update opportunities set scheduled_for = '2020-01-01T09:00'").run();
    await chamar("processScheduledSends");
    expect(tarefas).toHaveLength(1);
    expect((await cartao(teste)).sendStatus).toBe("enviado");
  });

  test("vários cartões de teste criados ao mesmo tempo continuam todos de teste", async () => {
    const ids = await Promise.all([1, 2, 3].map(() => chamar("criarCartaoTeste")));
    for (const { id } of ids) {
      await chamar("approveAndPrepare", { id, mode: "agora", scheduledFor: null });
      expect((await cartao(id)).teste).toBe(true);
    }
    expect(tarefas).toHaveLength(0);
  });

  test("editar o cartão de teste não tira a marca de teste", async () => {
    const { id } = await chamar("criarCartaoTeste");
    await chamar("updateOpportunity", { id, ...REAL, title: "Outro nome", score: 8, nota_motivo: "motivo" });
    const o = await cartao(id);
    expect(o.teste).toBe(true);
    await chamar("approveAndPrepare", { id, mode: "agora", scheduledFor: null });
    expect(tarefas).toHaveLength(0);
  });

  test("outras ações não criam nem renomeiam cartão com o título de teste", async () => {
    await expect(chamar("addOpportunity", { ...REAL, title: "Cartão de teste (nada é enviado)" })).rejects.toThrow("nome reservado");
    const { id } = await chamar("addOpportunity", REAL);
    await expect(
      chamar("updateOpportunity", { id, ...REAL, title: "cartão de teste (nada é enviado)" }),
    ).rejects.toThrow("nome reservado");
    expect((await cartao(id)).teste).toBe(false);
  });

  test("cartão de teste não ocupa vaga dos envios de verdade agendados", async () => {
    const { id: teste } = await chamar("criarCartaoTeste");
    await chamar("approveAndPrepare", { id: teste, mode: "agendar", scheduledFor: "2030-01-01T09:00" });
    for (const n of [1, 2, 3]) {
      const t = `Projeto ${n}`;
      const { id } = await chamar("addOpportunity", { ...REAL, title: t });
      await chamar("updateOpportunity", { id, ...REAL, title: t, score: 8, nota_motivo: "motivo", rascunho: `Oi, sobre o projeto ${n}: ${"abcdefghij".repeat(n)} posso fazer ${n * 7} telas.` });
      await chamar("approveAndPrepare", { id, mode: "agendar", scheduledFor: "2030-01-01T09:00" });
    }
    sqlite.prepare("update opportunities set scheduled_for = '2020-01-01T09:00'").run();
    await chamar("processScheduledSends");
    expect(tarefas).toHaveLength(3);
    expect((await cartao(teste)).sendStatus).toBe("enviado");
  });

  test("a atualização automática não mexe no cartão de teste nem cria outro", async () => {
    const { id } = await chamar("criarCartaoTeste");
    await chamar("saveRefresh", {
      summary: "teste",
      opportunities: [
        { ...REAL, title: "Cartão de teste (nada é enviado)", stage: "descartado", score: 8, nota_motivo: "x" },
        { ...REAL, title: "cartão de teste (nada é enviado)", stage: "aguardando_decisao", score: null, nota_motivo: "" },
      ],
      activity: [],
      tasks: [],
    });
    const lista = (await chamar("getDashboard", { today: "2026-12-16" })).opportunities as any[];
    expect(lista.filter((o) => o.teste)).toHaveLength(1);
    expect((await cartao(id)).stage).toBe("aguardando_decisao");
  });
});
