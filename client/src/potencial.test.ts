import { describe, expect, it } from "bun:test";
import { contarPotencial, dataHora, temPotencial } from "./potencial";

describe("temPotencial", () => {
  it("nota 7 ou mais em Aguardando decisão tem potencial", () => {
    expect(temPotencial({ stage: "aguardando_decisao", score: 7 })).toBe(true);
    expect(temPotencial({ stage: "aguardando_decisao", score: 10 })).toBe(true);
  });
  it("nota abaixo de 7, sem nota ou em outra etapa não tem", () => {
    expect(temPotencial({ stage: "aguardando_decisao", score: 6 })).toBe(false);
    expect(temPotencial({ stage: "aguardando_decisao", score: null })).toBe(false);
    expect(temPotencial({ stage: "proposta_enviada", score: 9 })).toBe(false);
  });
  it("cartão de teste não entra na conta do aviso", () => {
    const lista = [
      { stage: "aguardando_decisao", score: 8, teste: true },
      { stage: "aguardando_decisao", score: 9 },
      { stage: "aguardando_decisao", score: 4 },
    ];
    expect(contarPotencial(lista)).toBe(1);
  });
});

it("dataHora mostra dia e hora no fuso de Brasília", () => {
  expect(dataHora("2026-12-18T12:30:00Z")).toBe("18/12 às 09:30");
  expect(dataHora("nada")).toBe("");
});
