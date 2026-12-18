/**
 * Modelo de resposta quando o cliente responde à proposta.
 *
 *
 * O painel é de quem usa: nada de outra empresa fica
 * no texto (página, manutenção, SEO, preços, nomes, @). O que é do negócio virou campo que o dono do painel
 * preenche uma vez (o serviço, o que entrega, como recebe e o próximo passo) e o que muda a cada cliente
 * virou campo do cartão (nome, valor e os dois prazos). Campo vazio aparece entre colchetes.
 * O painel só mostra o texto pronto para copiar: nada é enviado daqui.
 *
 * Ideias do texto original que ficaram (base do modelo):
 *  - preço fechado, sem desconto;
 *  - prazo curto e honesto, explicando por que é menor que o prazo da proposta;
 *  - fecha direto, sem oferecer prévia antes de fechar.
 *
 * Este arquivo é igual em painel/src/resposta/resposta.ts e painel-muse/client/src/resposta.ts
 * (servidor/src/modelo-resposta.test.ts confere). Só regras puras, testadas em painel/src/resposta/resposta.test.ts.
 */

export const MODELO_RESPOSTA_CLIENTE = `Oi [nome], mando sim. Pelo serviço de [serviço], o valor fica R$ [valor], preço fechado. Na proposta eu coloquei [prazo longo] por segurança, mas olhando o que tu precisa, consigo entregar em [prazo curto] depois que receber o que preciso de ti.

O que eu entrego: [o que entrego].

Pagamento: [forma de pagamento].

Assim que fechar, [próximo passo].

Se fizer sentido pra ti, me avisa que a gente começa.`;

/** O que muda a cada cliente: preenchido no cartão. */
export interface CamposDoCartao {
  nome: string;
  valor: string;
  prazoLongo: string;
  prazoCurto: string;
}

/** O que é do dono do painel: preenchido uma vez e igual em todos os cartões. */
export interface CamposDoServico {
  servico: string;
  entrega: string;
  pagamento: string;
  proximoPasso: string;
}

export type CamposDoModelo = CamposDoCartao & CamposDoServico;
export type CampoDoCartao = keyof CamposDoCartao;
export type CampoDoServico = keyof CamposDoServico;
export type CampoDoModelo = keyof CamposDoModelo;

export interface CampoDoTexto<C extends CampoDoModelo = CampoDoModelo> {
  chave: C;
  marca: string;
  /** Nome que entra no "Falta preencher". */
  rotulo: string;
  /** Rótulo do campo na tela. */
  campo: string;
  /** Exemplo que aparece dentro do campo vazio. */
  exemplo: string;
}

export const CAMPOS_DO_CARTAO: readonly CampoDoTexto<CampoDoCartao>[] = Object.freeze([
  { chave: "nome", marca: "[nome]", rotulo: "nome", campo: "Nome", exemplo: "Ana" },
  { chave: "valor", marca: "[valor]", rotulo: "valor", campo: "Valor (R$)", exemplo: "1.500" },
  { chave: "prazoLongo", marca: "[prazo longo]", rotulo: "prazo longo", campo: "Prazo longo", exemplo: "30 dias" },
  { chave: "prazoCurto", marca: "[prazo curto]", rotulo: "prazo curto", campo: "Prazo curto", exemplo: "10 dias" },
] as CampoDoTexto<CampoDoCartao>[]);

export const CAMPOS_DO_SERVICO: readonly CampoDoTexto<CampoDoServico>[] = Object.freeze([
  { chave: "servico", marca: "[serviço]", rotulo: "serviço", campo: "Serviço", exemplo: "edição de vídeo" },
  { chave: "entrega", marca: "[o que entrego]", rotulo: "o que entrega", campo: "O que entrega", exemplo: "4 vídeos editados, com legenda" },
  { chave: "pagamento", marca: "[forma de pagamento]", rotulo: "pagamento", campo: "Forma de pagamento", exemplo: "Pix ou cartão" },
  { chave: "proximoPasso", marca: "[próximo passo]", rotulo: "próximo passo", campo: "Próximo passo", exemplo: "eu te mando o contrato pra assinar" },
] as CampoDoTexto<CampoDoServico>[]);

const ORDEM_NO_TEXTO: readonly CampoDoModelo[] = ["nome", "servico", "valor", "prazoLongo", "prazoCurto", "entrega", "pagamento", "proximoPasso"];

/** Todos os campos, na ordem em que aparecem no texto. */
export const CAMPOS_DO_MODELO: readonly CampoDoTexto[] = Object.freeze(
  ORDEM_NO_TEXTO.map((chave) => [...CAMPOS_DO_CARTAO, ...CAMPOS_DO_SERVICO].find((c) => c.chave === chave) as CampoDoTexto),
);

export const CARTAO_VAZIO: CamposDoCartao = Object.freeze({ nome: "", valor: "", prazoLongo: "", prazoCurto: "" });
export const SERVICO_VAZIO: CamposDoServico = Object.freeze({ servico: "", entrega: "", pagamento: "", proximoPasso: "" });

/** O que o usuário digitou, numa linha só, sem o "R$" e a pontuação que o modelo já escreve. */
export function limparCampo(chave: CampoDoModelo, valor: string | undefined | null): string {
  // Ponto, vírgula ou dois-pontos no fim sairiam dobrados: o modelo já põe a pontuação depois do campo.
  let v = (valor ?? "").replace(/\s+/g, " ").trim().replace(/[.,;:!]+$/, "").trim();
  // O modelo já escreve "R$" antes do valor: sai do começo e "reais" sai do fim.
  if (chave === "valor") v = v.replace(/^R\$\s*/i, "").replace(/\s*reais$/i, "").trim();
  // Maiúscula e minúscula ficam como a pessoa escreveu (nome próprio e sigla não se estragam);
  // os exemplos dos campos já vêm em minúscula.
  return v;
}

/** Campos ainda vazios, pelo nome que o usuário lê, na ordem do texto. */
export function camposQueFaltam(campos: Partial<CamposDoModelo>): string[] {
  return CAMPOS_DO_MODELO.filter((c) => limparCampo(c.chave, campos[c.chave]) === "").map((c) => c.rotulo);
}

const MARCAS = new RegExp(CAMPOS_DO_MODELO.map((c) => c.marca.replace(/[[\]]/g, "\\$&")).join("|"), "g");

/**
 * Troca as marcas pelo que o usuário digitou, numa passada só: o que ele digita nunca vira marca de novo.
 * Campo vazio fica com a marca, para o usuário ver o que falta.
 */
export function preencherModelo(campos: Partial<CamposDoModelo>, modelo: string = MODELO_RESPOSTA_CLIENTE): string {
  return modelo.replace(MARCAS, (marca) => {
    const campo = CAMPOS_DO_MODELO.find((c) => c.marca === marca);
    if (!campo) return marca;
    const v = limparCampo(campo.chave, campos[campo.chave]);
    return v === "" ? marca : v;
  });
}

/**
 * O serviço que o cadastro já tem (painel/), só quando ele vende um serviço só: com vários, a resposta é sobre
 * um projeto e a pessoa escolhe. A entrega do cadastro não entra: ela fala de prazo e brigaria com [prazo curto].
 */
export function servicoDoCadastro(perfil: { servicos?: readonly string[] | null } | null | undefined): CamposDoServico {
  const servicos = (perfil?.servicos ?? []).map((s) => s.trim()).filter(Boolean);
  return { ...SERVICO_VAZIO, servico: servicos.length === 1 ? (servicos[0] ?? "") : "" };
}
