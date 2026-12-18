// Aviso de potencial: projeto novo que entra em "Aguardando decisão" com nota 7 ou mais.
// Cartão de teste não conta: ele nunca é enviado.
export const NOTA_POTENCIAL = 7;

export interface ComNota {
  stage?: string | null;
  score?: number | null;
  teste?: boolean | null;
}

export function temPotencial(o: ComNota): boolean {
  return o.stage === "aguardando_decisao" && typeof o.score === "number" && o.score >= NOTA_POTENCIAL;
}

export function contarPotencial(lista: ComNota[]): number {
  return lista.filter((o) => temPotencial(o) && !o.teste).length;
}

/** Data e hora curtas no fuso do painel, ex.: "18/12 às 09:30". */
export function dataHora(iso: string, fuso = "America/Sao_Paulo"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, ...o }).format(d);
  return `${f({ day: "2-digit", month: "2-digit" })} às ${f({ hour: "2-digit", minute: "2-digit", hour12: false })}`;
}
