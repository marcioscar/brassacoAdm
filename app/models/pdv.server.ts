/**
 * Contas a receber, Inadimplentes e Vendas do PDV, pela API que o próprio PDV
 * expõe para o financeiro (`/api/financeiro/recebiveis`, `/inadimplentes` e `/vendas`).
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
	rota: "recebiveis" | "inadimplentes" | "vendas" = "recebiveis",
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

export type ItemVendaPdv = {
	codigo: string;
	descricao: string;
	quantidade: number;
	unidade: string;
	preco: number;
	subtotal: number;
};

export type CobrancaVendaPdv = {
	id: string;
	parcela: number;
	parcelas: number;
	situacao: string;
	valor: number;
	vencimento: string;
	tipo?: string | null;
	recebidoEm?: string | null;
	/** Ainda dá para dar baixa (a régua do PDV). */
	emAberto: boolean;
};

export type VendaPdv = {
	id: string;
	numero: number;
	loja: string;
	criadaEm: string;
	clienteNome: string | null;
	clienteCpfCnpj: string | null;
	operador: string;
	caixa: string;
	vendedorNome: string | null;
	forma: string;
	itens: ItemVendaPdv[];
	subtotal: number;
	desconto: number;
	acrescimo: number | null;
	recebido: number | null;
	troco: number | null;
	total: number;
	canceladaEm: string | null;
	canceladaPor: string | null;
	notaMantidaNoCancelamento: string | null;
	pixTxid: string | null;
	pixPagoEm: string | null;
	pixPagador: string | null;
	pixConferidoEm: string | null;
	pixConferidoPor: string | null;
	cobrancas: CobrancaVendaPdv[];
	/** Calculados no PDV. */
	rotuloPagamento: string;
	condicaoRotulo: string | null;
	valorPixAntecipado: number;
	geraCobranca: boolean;
};

export type ConsultaVendas = {
	filtro: {
		loja: string;
		de: string;
		ate: string;
		numero: string;
		cliente: string;
		forma: string;
		valor: string;
		nota: "" | "sem" | "com";
		situacao: "todas" | "validas" | "canceladas" | "canceladasComNota" | "pixNaoConferido";
		pagina: number;
	};
	lojas: { codigo: string; nome: string }[];
	formas: { id: string; rotulo: string }[];
	vendas: VendaPdv[];
	total: number;
	foraDoPeriodo: number;
	paginas: number;
	resumo: { vendas: number; faturamento: number; canceladas: number };
};

/** A tela Vendas da rede do PDV, com os mesmos parâmetros de URL. */
export async function consultarVendasPdv(params: URLSearchParams) {
	const qs = params.toString();
	return (await chamar("GET", qs ? `?${qs}` : "", undefined, "vendas")) as unknown as ConsultaVendas;
}

/** Marca o Pix antecipado da venda como achado no extrato (feito pelo PDV). */
export async function conferirPixNoPdv(vendaId: string, usuario: string) {
	const r = await chamar("POST", "", new URLSearchParams({ intencao: "conferirPix", vendaId, usuario }), "vendas");
	return r as { ok: true } | { ok: false; erro: string };
}

/**
 * O documento da venda vindo do PDV (PDF do boleto, cupom ou QR do Pix na
 * entrega), para abrir aqui sem login no PDV. Devolve a resposta do PDV como veio.
 */
export async function documentoDoPdv(vendaId: string, documento: "boleto" | "cupom" | "pix", extra: URLSearchParams) {
	const busca = new URLSearchParams(extra);
	busca.set("documento", documento);
	busca.set("vendaId", vendaId);
	return repassarDoPdv("vendas", busca);
}

/** A folha de conferência de Contas a receber do PDV, com o filtro da tela. */
export async function impressaoRecebiveisPdv(filtro: URLSearchParams, usuario: string) {
	const busca = new URLSearchParams(filtro);
	busca.delete("pagina");
	busca.set("documento", "impressao");
	busca.set("usuario", usuario);
	return repassarDoPdv("recebiveis", busca);
}

/** A folha de impressão de Inadimplentes do PDV, com quem a emitiu no rodapé. */
export async function impressaoInadimplentesPdv(loja: string | null, usuario: string) {
	const busca = new URLSearchParams({ documento: "impressao", usuario });
	if (loja) busca.set("loja", loja);
	return repassarDoPdv("inadimplentes", busca);
}

/** Busca um documento no PDV e devolve a resposta como veio (tipo, nome do arquivo). */
async function repassarDoPdv(rota: "vendas" | "inadimplentes" | "recebiveis", busca: URLSearchParams) {
	const base = urlDoPdv();
	const chave = process.env.PDV_API_KEY?.trim();
	if (!base || !chave) return new Response("Falta configurar PDV_URL e PDV_API_KEY", { status: 503 });
	let r: Response;
	try {
		r = await fetch(`${base}/api/financeiro/${rota}?${busca}`, {
			headers: { authorization: `Bearer ${chave}` },
			signal: AbortSignal.timeout(60_000),
		});
	} catch {
		return new Response("O PDV não respondeu; tente de novo em instantes", { status: 502 });
	}
	const headers = new Headers({ "cache-control": r.headers.get("cache-control") ?? "private, max-age=60" });
	for (const h of ["content-type", "content-disposition"]) {
		const v = r.headers.get(h);
		if (v) headers.set(h, v);
	}
	return new Response(r.body, { status: r.status, headers });
}
