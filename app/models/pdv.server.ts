/**
 * Contas a receber e Inadimplentes do PDV, pela API que o próprio PDV expõe
 * para o financeiro (`/api/financeiro/recebiveis` e `/api/financeiro/inadimplentes`).
 *
 * O financeiro não lê nem grava as cobranças direto: a consulta e a baixa são as
 * do PDV (a baixa tira o QR do ar e cancela o boleto no Inter, que este app não
 * faz — aqui o Inter é só `extrato.read`). Variáveis: `PDV_URL` (ex.:
 * https://pdv.brassaco.com) e `PDV_API_KEY`, igual à `FINANCEIRO_API_KEY` do PDV.
 */

export type RecebivelPdv = {
	origem: "pdv" | "antigo";
	id: string;
	vendaId: string | null;
	vendaNumero: number | null;
	loja: string;
	parcela: number;
	parcelas: number;
	situacao: string;
	valor: number;
	vencimento: string;
	pagoEm: string | null;
	linhaDigitavel: string | null;
	nossoNumero: string | null;
	documento: string | null;
	vendaEm: string | null;
	clienteNome: string | null;
	clienteCpfCnpj: string | null;
	vendaCancelada: boolean;
	pixNaChave: { idTransacao: string; valor: number; em: string; pagador: string | null; pelo: string } | null;
};

export type ConsultaRecebiveis = {
	filtro: {
		loja: string;
		por: "vencimento" | "pagamento";
		de: string;
		ate: string;
		numero: string;
		cliente: string;
		situacao: "abertas" | "vencidas" | "recebidas" | "canceladas" | "todas";
		pagina: number;
	};
	lojas: { codigo: string; nome: string }[];
	hoje: string;
	recebiveis: RecebivelPdv[];
	total: number;
	foraDoPeriodo: number;
	paginas: number;
	resumo: {
		aberto: number;
		abertoQuantidade: number;
		vencido: number;
		vencidoQuantidade: number;
		recebido: number;
		recebidoQuantidade: number;
	};
};

export function pdvConfigurado() {
	return Boolean(process.env.PDV_URL?.trim() && process.env.PDV_API_KEY?.trim());
}

/** Endereço público do PDV, para abrir a venda ou o boleto lá. */
export function urlDoPdv() {
	return process.env.PDV_URL?.trim().replace(/\/+$/, "") ?? null;
}

async function chamar(
	metodo: "GET" | "POST",
	busca: string,
	corpo?: URLSearchParams,
	rota: "recebiveis" | "inadimplentes" = "recebiveis",
) {
	const base = urlDoPdv();
	const chave = process.env.PDV_API_KEY?.trim();
	if (!base || !chave) throw new Error("Falta configurar PDV_URL e PDV_API_KEY no servidor do financeiro");
	let r: Response;
	try {
		r = await fetch(`${base}/api/financeiro/${rota}${busca}`, {
			method: metodo,
			headers: { authorization: `Bearer ${chave}` },
			body: corpo,
			signal: AbortSignal.timeout(60_000),
		});
	} catch {
		throw new Error("O PDV não respondeu; tente de novo em instantes");
	}
	const dados = (await r.json().catch(() => null)) as { ok?: boolean; erro?: string } | null;
	if (!r.ok && !(r.status === 400 && dados?.erro)) {
		throw new Error(dados?.erro ? `PDV: ${dados.erro}` : `O PDV recusou a consulta (${r.status})`);
	}
	return dados;
}

/** A consulta da tela do PDV, com os mesmos parâmetros de URL (de, ate, por, loja, numero, cliente, situacao, pagina). */
export async function consultarRecebiveisPdv(params: URLSearchParams) {
	const qs = params.toString();
	return (await chamar("GET", qs ? `?${qs}` : "")) as unknown as ConsultaRecebiveis;
}

/** Baixa (pagou na loja) ou confirmação do pix na chave, feita pelo PDV. */
export async function baixarNoPdv(campos: Record<string, string>) {
	const r = await chamar("POST", "", new URLSearchParams(campos));
	return r as { ok: true; baixa: string } | { ok: false; erro: string };
}

export type BoletoDoDevedor = {
	id: string;
	origem: "pdv" | "antigo";
	referencia: string;
	conta: string;
	loja: string;
	documento: string;
	vencimento: string;
	valor: number;
	situacao: string;
	linhaDigitavel: string | null;
};

export type Devedor = {
	documento: string | null;
	documentos: string[];
	nome: string;
	nomeFantasia: string | null;
	clienteId: string | null;
	telefone: string | null;
	contato: string | null;
	total: number;
	diasAtraso: number;
	boletos: BoletoDoDevedor[];
};

type Soma = { valor: number; quantidade: number };
type PorOrigem = { pdv: Soma; antigo: Soma };

export type ConsultaInadimplentes = {
	devedores: Devedor[];
	expirados: Devedor[];
	resumo: { vencido: PorOrigem; expirado: PorOrigem; aVencer: PorOrigem; recebido30: PorOrigem; ultimaBusca: string | null };
	pagamentos: { origem: "pdv" | "antigo"; quando: string; nome: string; referencia: string; valor: number; situacao: string }[];
	loja: string | null;
	lojas: string[];
};

export type ResultadoDaBusca = {
	contas: { conta: string; trazidos: number; novos: number; atualizados: number; erro?: string }[];
	ignoradosDoPdv: number;
};

/** A tela de Inadimplentes do PDV (`?loja=QI` ou todas). */
export async function consultarInadimplentesPdv(loja: string | null) {
	return (await chamar("GET", loja ? `?loja=${encodeURIComponent(loja)}` : "", undefined, "inadimplentes")) as unknown as ConsultaInadimplentes;
}

/** Baixa na loja ou "Atualizar do Inter" (boletos do sistema antigo), feitas pelo PDV. */
export async function acaoInadimplentesPdv(campos: Record<string, string>) {
	const r = await chamar("POST", "", new URLSearchParams(campos), "inadimplentes");
	return r as { ok: true; baixa?: string; busca?: ResultadoDaBusca } | { ok: false; erro: string };
}
