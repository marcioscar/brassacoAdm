import { db } from "~/db.server";
import { ESTIMATIVA_CARTAO, MAQUINAS_STONE } from "~/lib/stone";
import {
	dataCivilBrasil,
	dataCivilISO,
	parseDataCivilISO,
	somarDiasCivil,
} from "~/lib/mes-ano";
import type { StatusMaquinaStone } from "~/models/stone.server";
import { INICIO_FLUXO } from "~/lib/fluxo";
import { ehTransferenciaEntreLojas } from "~/utils/financeiro";

/**
 * Fluxo de caixa PREVISTO: o que vai entrar e sair a partir de hoje.
 * Só lê — não grava nada, nem nas receitas.
 *
 * Entradas
 * - stone: parcelas de cartão ainda não pagas, pelo valor líquido e pela data
 *   prevista que a própria Stone informou;
 * - cartao_estimado: vendas de cartão do PDV que a Stone ainda não informou
 *   (as de hoje, e todas as da SDS, que ainda não tem chave), com prazo e taxa
 *   de `ESTIMATIVA_CARTAO`;
 * - inter_cobranca: boletos/pix-cobrança que o PDV gerou no Inter (vendas a prazo);
 * - inter_boleto: os outros boletos emitidos no Inter.
 * Saídas
 * - conta_pagar: despesas não pagas (Contas a pagar), pela data de vencimento;
 * - folha: lançamentos da folha ainda não pagos.
 *
 * `vendas`, `cobrancas`, `boletos_externos` e `lojas` são coleções do ERP/PDV:
 * aqui só se LÊ delas, por consulta crua, sem modelo no Prisma.
 */

export type OrigemFluxo =
	| "stone"
	| "cartao_estimado"
	| "inter_cobranca"
	| "inter_boleto"
	| "conta_pagar"
	| "folha";

export type ItemFluxo = {
	/** `YYYY-MM-DD` */
	data: string;
	tipo: "entrada" | "saida";
	origem: OrigemFluxo;
	loja: string | null;
	descricao: string;
	valor: number;
};

/** Situações do Inter que ainda vão virar dinheiro. */
const SITUACOES_A_RECEBER = ["A_RECEBER", "ATRASADO"];

type DataBruta = Date | string | { $date: string | { $numberLong: string } } | null | undefined;

function lerData(v: DataBruta): Date | null {
	if (v == null) return null;
	if (v instanceof Date) return v;
	if (typeof v === "string") return new Date(v);
	const d = v.$date;
	return new Date(typeof d === "string" ? d : Number(d.$numberLong));
}

/** Data civil de um campo do ERP gravado como meio-dia/15h UTC (ex.: `vencimento`). */
function dataCivilDoCampo(v: DataBruta): Date | null {
	const d = lerData(v);
	return d ? dataCivilBrasil(d) : null;
}

async function consultar<T>(colecao: string, pipeline: unknown[]): Promise<T[]> {
	const r = (await db.$runCommandRaw({
		aggregate: colecao,
		pipeline,
		// Sem batchSize o Mongo devolve só os 101 primeiros documentos no primeiro lote.
		cursor: { batchSize: 1_000_000 },
		// biome-ignore lint: o tipo do Prisma não aceita o pipeline genérico.
	} as any)) as unknown as { cursor: { firstBatch: T[] } };
	return r.cursor.firstBatch;
}

function dataMongo(d: Date) {
	return { $date: d.toISOString() };
}

/** Sábado/domingo → segunda (a Stone e os bancos não pagam no fim de semana). */
function proximoDiaUtil(d: Date) {
	const dia = d.getUTCDay();
	if (dia === 6) return somarDiasCivil(d, 2);
	if (dia === 0) return somarDiasCivil(d, 1);
	return d;
}

function formatarDiaCurto(d: Date) {
	return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const NOME_TIPO: Record<string, string> = {
	debito: "débito",
	credito: "crédito",
	"pre-pago": "pré-pago",
};

/** Soma itens iguais (mesmo dia, origem, loja e descrição) numa linha só. */
function agrupar(itens: (ItemFluxo & { quantidade?: number })[]) {
	const mapa = new Map<string, ItemFluxo & { quantidade: number }>();
	for (const i of itens) {
		const k = `${i.data}|${i.origem}|${i.loja}|${i.descricao}`;
		const atual = mapa.get(k);
		if (atual) {
			atual.valor += i.valor;
			atual.quantidade += i.quantidade ?? 1;
		} else mapa.set(k, { ...i, quantidade: i.quantidade ?? 1 });
	}
	return [...mapa.values()].map(({ quantidade, ...i }) => ({
		...i,
		descricao: quantidade > 1 ? `${i.descricao} (${quantidade} vendas)` : i.descricao,
	}));
}

/** Parcelas da Stone ainda não pagas. Antes de hoje e já coberto por arquivo baixado = atrasado. */
async function entradasStone(hoje: Date, ate: Date, status: StatusMaquinaStone[]) {
	const ultimoPorMaquina = new Map(status.map((s) => [s.stoneCode, parseDataCivilISO(s.ultimoDia)]));
	const parcelas = await db.stone_parcelas.findMany({
		where: {
			cancelada: false,
			OR: [{ pagaEm: null }, { pagaEm: { isSet: false } }],
			previstaEm: { lte: ate },
		},
		select: { stoneCode: true, loja: true, tipo: true, liquido: true, previstaEm: true },
	});
	const previstos: ItemFluxo[] = [];
	const atrasados: ItemFluxo[] = [];
	for (const p of parcelas) {
		const tipo = NOME_TIPO[p.tipo ?? ""] ?? "cartão";
		let data = p.previstaEm;
		if (data < hoje) {
			const ultimo = ultimoPorMaquina.get(p.stoneCode);
			// O pagamento do dia só aparece no arquivo daquele dia; se ainda não
			// baixamos esse arquivo, continua "previsto" (para hoje).
			if (ultimo && ultimo >= data) {
				atrasados.push({
					data: dataCivilISO(data),
					tipo: "entrada",
					origem: "stone",
					loja: p.loja,
					descricao: `Stone ${tipo} previsto ${formatarDiaCurto(data)} e não pago`,
					valor: p.liquido,
				});
				continue;
			}
			data = hoje;
		}
		previstos.push({
			data: dataCivilISO(data),
			tipo: "entrada",
			origem: "stone",
			loja: p.loja,
			descricao: `Stone ${tipo}`,
			valor: p.liquido,
		});
	}
	return { previstos: agrupar(previstos), atrasados: agrupar(atrasados) };
}

type VendaBruta = {
	loja: string;
	criadaEm: DataBruta;
	forma: string;
	total: number;
	creditoUsado?: number | null;
	pagamentos?: { forma: string; valor: number }[] | null;
};

/**
 * Vendas de cartão do PDV que a Stone ainda não informou. Por loja: depois do
 * último arquivo baixado da máquina dela; sem Stone (SDS), os últimos 31 dias.
 */
async function entradasCartaoEstimado(hoje: Date, ate: Date, status: StatusMaquinaStone[]) {
	const lojasComStone = new Map<string, Date>();
	for (const s of status) {
		const ultimo = parseDataCivilISO(s.ultimoDia);
		// Já há dados da Stone (mesmo sem chave neste servidor): estimar antes disso contaria em dobro.
		if (!s.temChave && !ultimo) continue;
		// Sem nenhum arquivo ainda: estima tudo desde 31 dias atrás.
		lojasComStone.set(s.loja, ultimo ? somarDiasCivil(ultimo, 1) : somarDiasCivil(hoje, -31));
	}
	const inicioPadrao = somarDiasCivil(hoje, -31);
	// Dia civil em Brasília começa 03:00 UTC.
	const inicioConsulta = new Date(inicioPadrao.getTime() + 3 * 3600_000);
	const vendas = await consultar<VendaBruta>("vendas", [
		{
			$match: {
				criadaEm: { $gte: dataMongo(inicioConsulta) },
				forma: { $in: ["debito", "credito", "misto"] },
				canceladaEm: null, // null também pega o campo ausente
			},
		},
		{ $project: { loja: 1, criadaEm: 1, forma: 1, total: 1, creditoUsado: 1, pagamentos: 1 } },
	]);

	const itens: ItemFluxo[] = [];
	for (const v of vendas) {
		const instante = lerData(v.criadaEm);
		if (!instante) continue;
		const diaVenda = dataCivilBrasil(instante);
		const desde = lojasComStone.get(v.loja) ?? inicioPadrao;
		if (diaVenda < desde) continue;
		const partes =
			v.forma === "misto"
				? (v.pagamentos ?? []).filter((p) => p.forma === "debito" || p.forma === "credito")
				: // Troca/devolução: o crédito do cliente abate o que passa no cartão.
					[{ forma: v.forma, valor: Number(v.total || 0) - Number(v.creditoUsado || 0) }];
		for (const p of partes) {
			if (!(p.valor > 0)) continue;
			const regra = ESTIMATIVA_CARTAO[p.forma as "debito" | "credito"];
			const data = proximoDiaUtil(somarDiasCivil(diaVenda, regra.dias));
			// Data já passada: a SDS (sem Stone) já recebeu; nas lojas com Stone não acontece.
			if (data < hoje || data > ate) continue;
			itens.push({
				data: dataCivilISO(data),
				tipo: "entrada",
				origem: "cartao_estimado",
				loja: v.loja,
				descricao: `Cartão ${NOME_TIPO[p.forma]} estimado (vendas de ${formatarDiaCurto(diaVenda)})`,
				valor: p.valor * (1 - regra.taxa),
			});
		}
	}
	return agrupar(itens);
}

type CobrancaBruta = {
	loja: string;
	valor: number;
	vencimento: DataBruta;
	vendaNumero?: number;
	parcela?: number;
	parcelas?: number;
	clienteNome?: string | null;
};

async function entradasInterCobrancas(ate: Date) {
	const cobrancas = await consultar<CobrancaBruta>("cobrancas", [
		{
			$match: {
				situacao: { $in: SITUACOES_A_RECEBER },
				vencimento: { $lte: dataMongo(somarDiasCivil(ate, 1)) },
			},
		},
		{ $lookup: { from: "vendas", localField: "vendaId", foreignField: "_id", as: "venda" } },
		{
			$project: {
				loja: 1,
				valor: 1,
				vencimento: 1,
				vendaNumero: 1,
				parcela: 1,
				parcelas: 1,
				clienteNome: { $arrayElemAt: ["$venda.clienteNome", 0] },
			},
		},
	]);
	return cobrancas.flatMap((c): ItemFluxo[] => {
		const venc = dataCivilDoCampo(c.vencimento);
		// Vencimento no fim de semana é pago na segunda.
		const d = venc && proximoDiaUtil(venc);
		if (!d || d > ate) return [];
		const parcela = (c.parcelas ?? 1) > 1 ? ` · parcela ${c.parcela}/${c.parcelas}` : "";
		return [
			{
				data: dataCivilISO(d),
				tipo: "entrada",
				origem: "inter_cobranca",
				loja: c.loja ?? null,
				descricao: `${c.clienteNome ?? "Cliente"} · venda #${c.vendaNumero ?? "?"}${parcela}`,
				valor: Number(c.valor || 0),
			},
		];
	});
}

type BoletoBruto = { conta: string; valor: number; vencimento: DataBruta; pagadorNome?: string | null };

async function entradasInterBoletos(ate: Date) {
	const boletos = await consultar<BoletoBruto>("boletos_externos", [
		{
			$match: {
				situacao: { $in: SITUACOES_A_RECEBER },
				vencimento: { $lte: dataMongo(somarDiasCivil(ate, 1)) },
			},
		},
		{ $project: { conta: 1, valor: 1, vencimento: 1, pagadorNome: 1 } },
	]);
	return boletos.flatMap((b): ItemFluxo[] => {
		const venc = dataCivilDoCampo(b.vencimento);
		const d = venc && proximoDiaUtil(venc);
		if (!d || d > ate) return [];
		// A conta MATRIZ do Inter é de QI e QNE juntas: sem loja definida.
		const loja = b.conta === "MATRIZ" ? null : b.conta;
		return [
			{
				data: dataCivilISO(d),
				tipo: "entrada",
				origem: "inter_boleto",
				loja,
				descricao: `${b.pagadorNome ?? "Boleto"}${b.conta === "MATRIZ" ? " · Matriz (QI/QNE)" : ""}`,
				valor: Number(b.valor || 0),
			},
		];
	});
}

async function saidasContasAPagar(ate: Date) {
	const despesas = await db.despesas.findMany({
		where: { pago: false, data: { gte: new Date("2025-01-01"), lte: ate } },
		select: { data: true, valor: true, fornecedor: true, descricao: true, loja: true },
	});
	return despesas.flatMap((d): ItemFluxo[] =>
		d.data
			? [
					{
						// Vence no fim de semana, paga na segunda.
						data: dataCivilISO(proximoDiaUtil(d.data)),
						tipo: "saida",
						origem: "conta_pagar",
						loja: d.loja || null,
						descricao: [d.fornecedor, d.descricao].filter(Boolean).join(" · ") || "Conta a pagar",
						valor: Number(d.valor || 0),
					},
				]
			: [],
	);
}

async function saidasFolha(ate: Date) {
	const funcionarios = await db.folha.findMany({ select: { nome: true, salarios: true } });
	const itens: ItemFluxo[] = [];
	for (const f of funcionarios) {
		for (const s of f.salarios ?? []) {
			if (s.pago || s.data > ate || s.data < new Date("2025-01-01")) continue;
			itens.push({
				data: dataCivilISO(s.data),
				tipo: "saida",
				origem: "folha",
				loja: null,
				descricao: `Folha · ${f.nome}${s.tipo === "salario" ? "" : " (13º)"}`,
				valor: Number(s.valor || 0),
			});
		}
	}
	return itens;
}

export type FluxoCaixa = {
	hoje: string;
	ate: string;
	/** Entradas e saídas de hoje até `ate`. */
	itens: ItemFluxo[];
	/** Vencido antes de hoje e ainda em aberto — fora do fluxo, mostrado à parte. */
	atrasados: ItemFluxo[];
};

export async function montarFluxoCaixa(
	hoje: Date,
	ate: Date,
	status: StatusMaquinaStone[],
): Promise<FluxoCaixa> {
	const [stone, estimado, cobrancas, boletos, contas, folha] = await Promise.all([
		entradasStone(hoje, ate, status),
		entradasCartaoEstimado(hoje, ate, status),
		entradasInterCobrancas(ate),
		entradasInterBoletos(ate),
		saidasContasAPagar(ate),
		saidasFolha(ate),
	]);
	const hojeISO = dataCivilISO(hoje);
	const todos = [...stone.previstos, ...estimado, ...cobrancas, ...boletos, ...contas, ...folha];
	return {
		hoje: hojeISO,
		ate: dataCivilISO(ate),
		itens: todos.filter((i) => i.data >= hojeISO),
		// Antes do início do controle de caixa não interessa (nem como atraso).
		atrasados: [...stone.atrasados, ...todos.filter((i) => i.data < hojeISO)].filter(
			(i) => i.data >= INICIO_FLUXO,
		),
	};
}

/**
 * O que já entrou e saiu de `desde` até ontem: receitas lançadas e despesas
 * pagas, sem as transferências entre lojas. Leva o saldo informado (de
 * `desde`) até o saldo de hoje, de onde o fluxo previsto parte.
 */
export async function movimentoRealizado(desde: Date, hoje: Date) {
	const [receitas, despesas] = await Promise.all([
		db.receitas.findMany({
			where: { data: { gte: desde, lt: hoje } },
			select: { valor: true, conta: true },
		}),
		db.despesas.findMany({
			where: { pago: true, data: { gte: desde, lt: hoje } },
			select: { valor: true, conta: true },
		}),
	]);
	const somar = (lista: { valor: number | null; conta: string | null }[]) =>
		lista.filter((x) => !ehTransferenciaEntreLojas(x.conta)).reduce((s, x) => s + Number(x.valor || 0), 0);
	return { recebido: somar(receitas), pago: somar(despesas) };
}

/** Lojas que têm máquina Stone configurada (as outras só têm cartão estimado). */
export const LOJAS_COM_STONE = [...new Set(MAQUINAS_STONE.map((m) => m.loja))];
