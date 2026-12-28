import { db } from "~/db.server";
import { MAQUINAS_STONE } from "~/lib/stone";
import { completarEventosStone, type EventoStone } from "~/models/stone.server";
import { dataCivilBrasil, dataCivilISO, parseDataCivilISO, somarDiasCivil } from "~/lib/mes-ano";
import { consultar, dataMongo, lerData, type DataBruta } from "~/models/erp.server";
import { DIAS_ANTES_PIX_ANTECIPADO, DIAS_ANTES_PIX_PELO_NOME, DIAS_DEPOIS_PIX_PELO_DOCUMENTO } from "~/lib/fluxo";
import {
	CONTA_INTER_DA_LOJA,
	CONTAS_INTER,
	creditosInter,
	interConfigurado,
	type CreditoInter,
} from "~/models/inter.server";

/**
 * Conciliação dos cartões: cada dia em que a Stone depositou vira, depois que
 * o usuário confirma, uma receita `cartao` da loja onde a máquina fica, com o
 * total depositado. Os depósitos vêm dos arquivos da Stone já baixados
 * (`stone_arquivos.depositos`), nunca do formulário.
 *
 * A receita leva `origem_stone = "STONECODE|YYYY-MM-DD"`, o que torna
 * confirmar de novo idempotente. Até a virada (dez/2026) o usuário digitava o
 * cartão pela conta do banco, não pela loja; por isso, num dia que já tem
 * receita de cartão digitada à mão, a comparação é pelo total do dia.
 */

type Deposito = { id: string | null; valor: number; banco: string | null; agencia: string | null; conta: string | null };

export type DepositoMaquina = {
	stoneCode: string;
	loja: string;
	titular: string;
	apelido: string;
	valor: number;
	depositos: Deposito[];
	/** lancada = confirmada aqui; manual = o dia já tem cartão digitado à mão. */
	status: "pendente" | "lancada" | "manual";
	valorLancado: number | null;
	/** Soma líquida das parcelas que a Stone tinha previsto pagar nesse dia. */
	previsto: number;
	/**
	 * Cobranças (e créditos) da própria Stone no depósito do dia — explicam a
	 * diferença entre `previsto` e `valor` (ex.: aluguel da máquina, R$ 79/mês).
	 * `lancada`: já virou despesa (`origem_stone_evento`).
	 */
	eventos: (EventoStone & { lancada: boolean })[];
};

export type DiaCartao = {
	dia: string;
	maquinas: DepositoMaquina[];
	totalStone: number;
	/** Soma das receitas de cartão digitadas à mão no dia (todas as lojas). */
	totalDigitado: number;
};

const origemStone = (stoneCode: string, dia: string) => `${stoneCode}|${dia}`;

function dataDoDia(dia: string) {
	const d = parseDataCivilISO(dia);
	if (!d) throw new Error(`Dia inválido: ${dia}`);
	return d;
}

function lerDepositos(json: unknown): Deposito[] {
	if (!Array.isArray(json)) return [];
	return json.map((d) => ({
		id: d?.id ?? null,
		valor: Number(d?.valor ?? 0),
		banco: d?.banco ?? null,
		agencia: d?.agencia ?? null,
		conta: d?.conta ?? null,
	}));
}

const arredondar = (v: number) => Math.round(v * 100) / 100;

/** Dias com depósito da Stone de `de` a `ate` (`YYYY-MM-DD`), mais recentes primeiro. */
export async function getDiasCartao(de: string, ate: string): Promise<DiaCartao[]> {
	const [arquivos, receitas, parcelas] = await Promise.all([
		db.stone_arquivos.findMany({ where: { data: { gte: de, lte: ate } } }),
		db.receitas.findMany({
			where: { conta: "cartao", data: { gte: dataDoDia(de), lt: somarDiasCivil(dataDoDia(ate), 1) } },
			select: { valor: true, data: true, origem_stone: true },
		}),
		db.stone_parcelas.findMany({
			where: { cancelada: false, previstaEm: { gte: dataDoDia(de), lt: somarDiasCivil(dataDoDia(ate), 1) } },
			select: { stoneCode: true, previstaEm: true, liquido: true },
		}),
	]);
	const previstoPor = new Map<string, number>();
	for (const p of parcelas) {
		const k = origemStone(p.stoneCode, dataCivilISO(p.previstaEm));
		previstoPor.set(k, (previstoPor.get(k) ?? 0) + p.liquido);
	}

	const lancadas = new Map<string, number>();
	const digitadoPorDia = new Map<string, number>();
	for (const r of receitas) {
		if (r.origem_stone) {
			lancadas.set(r.origem_stone, (lancadas.get(r.origem_stone) ?? 0) + Number(r.valor || 0));
		} else if (r.data) {
			const dia = r.data.toISOString().slice(0, 10);
			digitadoPorDia.set(dia, (digitadoPorDia.get(dia) ?? 0) + Number(r.valor || 0));
		}
	}

	// Arquivos baixados antes de guardarmos os eventos: só os dias em que o
	// depósito não bate com o previsto precisam deles, e são poucos.
	const eventosPor = new Map<string, EventoStone[]>();
	const faltando: { stoneCode: string; data: string }[] = [];
	for (const a of arquivos) {
		const k = origemStone(a.stoneCode, a.data);
		if (Array.isArray(a.eventos)) {
			eventosPor.set(k, a.eventos as unknown as EventoStone[]);
			continue;
		}
		const valor = lerDepositos(a.depositos).reduce((s, d) => s + d.valor, 0);
		if (valor > 0 && Math.abs(valor - (previstoPor.get(k) ?? 0)) >= 0.05) faltando.push(a);
	}
	for (let i = 0; i < faltando.length; i += 6) {
		await Promise.all(
			faltando.slice(i, i + 6).map(async (a) => {
				const ev = await completarEventosStone(a.stoneCode, a.data);
				if (ev) eventosPor.set(origemStone(a.stoneCode, a.data), ev);
			}),
		);
	}
	const chavesEventos = [...eventosPor.entries()].flatMap(([k, evs]) =>
		evs.map((e) => origemEventoStone(k.split("|")[0], e.id)),
	);
	const eventosLancados = new Set(
		chavesEventos.length
			? (
					await db.despesas.findMany({
						where: { origem_stone_evento: { in: chavesEventos } },
						select: { origem_stone_evento: true },
					})
				).map((d) => d.origem_stone_evento)
			: [],
	);

	const porDia = new Map<string, DepositoMaquina[]>();
	for (const a of arquivos) {
		const depositos = lerDepositos(a.depositos);
		if (!depositos.length) continue;
		const m = MAQUINAS_STONE.find((x) => x.stoneCode === a.stoneCode);
		const origem = origemStone(a.stoneCode, a.data);
		const lancado = lancadas.get(origem);
		const lista = porDia.get(a.data) ?? [];
		lista.push({
			stoneCode: a.stoneCode,
			loja: m?.loja ?? a.loja,
			titular: m?.titular ?? "",
			apelido: m?.apelido ?? a.stoneCode,
			valor: arredondar(depositos.reduce((s, d) => s + d.valor, 0)),
			depositos,
			status: lancado != null ? "lancada" : digitadoPorDia.has(a.data) ? "manual" : "pendente",
			valorLancado: lancado ?? null,
			previsto: arredondar(previstoPor.get(origem) ?? 0),
			eventos: (eventosPor.get(origem) ?? []).map((e) => ({
				...e,
				lancada: eventosLancados.has(origemEventoStone(a.stoneCode, e.id)),
			})),
		});
		porDia.set(a.data, lista);
	}

	return [...porDia.entries()]
		.map(([dia, maquinas]) => ({
			dia,
			maquinas: maquinas.sort((x, y) => x.loja.localeCompare(y.loja)),
			totalStone: arredondar(maquinas.reduce((s, m) => s + m.valor, 0)),
			totalDigitado: arredondar(digitadoPorDia.get(dia) ?? 0),
		}))
		.sort((a, b) => b.dia.localeCompare(a.dia));
}

/** Lança (ou atualiza) a receita de cartão dos depósitos de uma máquina num dia. */
export async function confirmarCartao(stoneCode: string, dia: string) {
	const m = MAQUINAS_STONE.find((x) => x.stoneCode === stoneCode);
	if (!m) throw new Error(`Máquina Stone desconhecida: ${stoneCode}`);
	const arquivo = await db.stone_arquivos.findFirst({ where: { stoneCode, data: dia } });
	const valor = arredondar(lerDepositos(arquivo?.depositos).reduce((s, d) => s + d.valor, 0));
	if (!arquivo || valor <= 0) throw new Error(`Sem depósito da Stone em ${dia} na máquina ${m.apelido}.`);
	const origem = origemStone(stoneCode, dia);
	const existente = await db.receitas.findFirst({ where: { origem_stone: origem } });
	if (existente) {
		await db.receitas.update({ where: { id: existente.id }, data: { valor } });
		return;
	}
	await db.receitas.create({
		data: { conta: "cartao", descricao: "cartao", valor, loja: m.loja, data: dataDoDia(dia), origem_stone: origem },
	});
}

const origemEventoStone = (stoneCode: string, eventoId: string) => `${stoneCode}|${eventoId}`;

/**
 * Lança como despesa paga uma cobrança da Stone descontada do depósito (o
 * aluguel da máquina…): conta Servicos, tipo fixo, fornecedor Stone, na loja da
 * máquina e no dia do depósito. O valor vem do arquivo guardado, nunca da tela;
 * `origem_stone_evento` torna confirmar de novo inofensivo.
 */
export async function lancarCobrancaStone(stoneCode: string, dia: string, eventoId: string) {
	const m = MAQUINAS_STONE.find((x) => x.stoneCode === stoneCode);
	if (!m) throw new Error(`Máquina Stone desconhecida: ${stoneCode}`);
	const arquivo = await db.stone_arquivos.findFirst({ where: { stoneCode, data: dia } });
	const eventos = Array.isArray(arquivo?.eventos) ? (arquivo.eventos as unknown as EventoStone[]) : [];
	const evento = eventos.find((e) => e.id === eventoId);
	if (!evento || evento.valor >= 0) throw new Error("Cobrança da Stone não encontrada nesse dia.");
	const origem = origemEventoStone(stoneCode, eventoId);
	if (await db.despesas.findFirst({ where: { origem_stone_evento: origem } })) return;
	const devida = evento.originalEm && evento.originalEm !== dia ? ` (devida em ${evento.originalEm.split("-").reverse().join("/")})` : "";
	await db.despesas.create({
		data: {
			conta: "Servicos",
			tipo: "fixo",
			valor: arredondar(-evento.valor),
			descricao: `Cobrança da Stone · máquina ${m.apelido}${devida}`,
			fornecedor: "Stone",
			data: dataDoDia(dia),
			pago: true,
			loja: m.loja,
			origem_stone_evento: origem,
		},
	});
}

// ---------------------------------------------------------------------------
// Conferência dos cartões: o que devia ter chegado e não chegou
// ---------------------------------------------------------------------------

export type ParcelaAtrasada = {
	stoneCode: string;
	loja: string;
	titular: string;
	/** `YYYY-MM-DD` */
	previstaEm: string;
	/** Dia da venda, `YYYY-MM-DD`. */
	vendaEm: string | null;
	tipo: string | null;
	parcela: number;
	parcelas: number | null;
	bruto: number;
	liquido: number;
	diasAtraso: number;
};

export type DiaVendaCartao = {
	dia: string;
	loja: string;
	pdv: number;
	pdvVendas: number;
	stone: number;
	stoneVendas: number;
	/** PDV − Stone. */
	diferenca: number;
	/** Explicação do usuário; `vale` = ainda é a mesma diferença (sai dos avisos). */
	explicacao: { motivo: string; usuario: string | null; diferenca: number; vale: boolean } | null;
};

export type ConferenciaCartao = {
	atrasadas: ParcelaAtrasada[];
	/** Por loja e dia, de `de` até o último arquivo baixado da máquina da loja. */
	vendas: DiaVendaCartao[];
};

type VendaCartaoPdv = {
	loja: string;
	criadaEm: DataBruta;
	forma: string;
	total: number;
	creditoUsado?: number | null;
	pagamentos?: { forma: string; valor: number }[] | null;
};

/** Parte da venda do PDV paga no cartão (débito + crédito). */
function valorCartaoPdv(v: VendaCartaoPdv) {
	if (v.forma === "misto") {
		return (v.pagamentos ?? [])
			.filter((p) => p.forma === "debito" || p.forma === "credito")
			.reduce((s, p) => s + Number(p.valor || 0), 0);
	}
	// Troca/devolução: o crédito do cliente abate o que passa no cartão.
	return Number(v.total || 0) - Number(v.creditoUsado || 0);
}

/**
 * Por dia de `de` a `ate`, o cartão do PDV da loja da máquina contra o que a
 * maquininha passou (bruto, canceladas fora).
 */
async function compararVendasCartao(
	m: (typeof MAQUINAS_STONE)[number],
	de: string,
	ate: string,
): Promise<DiaVendaCartao[]> {
	const vendas: DiaVendaCartao[] = [];
	// Dia civil em Brasília: das 03:00 UTC às 03:00 UTC do dia seguinte.
	const inicio = new Date(dataDoDia(de).getTime() + 3 * 3600_000);
	const fim = new Date(somarDiasCivil(dataDoDia(ate), 1).getTime() + 3 * 3600_000);
	const [doPdv, daStone] = await Promise.all([
		consultar<VendaCartaoPdv>("vendas", [
			{
				$match: {
					loja: m.loja,
					criadaEm: { $gte: dataMongo(inicio), $lt: dataMongo(fim) },
					forma: { $in: ["debito", "credito", "misto"] },
					canceladaEm: null, // null também pega o campo ausente
				},
			},
			{ $project: { loja: 1, criadaEm: 1, forma: 1, total: 1, creditoUsado: 1, pagamentos: 1 } },
		]),
		db.stone_parcelas.findMany({
			where: { stoneCode: m.stoneCode, cancelada: false, capturaEm: { gte: inicio, lt: fim } },
			select: { chave: true, capturaEm: true, bruto: true },
		}),
	]);

	const porDia = new Map<string, DiaVendaCartao>();
	const linha = (dia: string) => {
		let l = porDia.get(dia);
		if (!l) {
			l = { dia, loja: m.loja, pdv: 0, pdvVendas: 0, stone: 0, stoneVendas: 0, diferenca: 0, explicacao: null };
			porDia.set(dia, l);
		}
		return l;
	};
	for (const v of doPdv) {
		const instante = lerData(v.criadaEm);
		const valor = valorCartaoPdv(v);
		if (!instante || !(valor > 0)) continue;
		const l = linha(dataCivilISO(dataCivilBrasil(instante)));
		l.pdv += valor;
		l.pdvVendas++;
	}
	const contadas = new Set<string>();
	for (const p of daStone) {
		if (!p.capturaEm) continue;
		const l = linha(dataCivilISO(dataCivilBrasil(p.capturaEm)));
		l.stone += p.bruto; // soma de todas as parcelas = valor da venda
		if (!contadas.has(p.chave)) {
			contadas.add(p.chave);
			l.stoneVendas++;
		}
	}
	for (const l of porDia.values()) {
		l.pdv = arredondar(l.pdv);
		l.stone = arredondar(l.stone);
		l.diferenca = arredondar(l.pdv - l.stone);
		vendas.push(l);
	}
	return vendas;
}

/** Marca a diferença do dia como explicada. A diferença é recalculada aqui, não vem da tela. */
export async function explicarDiferencaCartao(loja: string, dia: string, motivo: string, usuario: string) {
	const m = MAQUINAS_STONE.find((x) => x.loja === loja);
	if (!m) throw new Error(`Loja sem máquina Stone: ${loja}`);
	if (!motivo.trim()) throw new Error("Escreva o motivo.");
	const [linha] = (await compararVendasCartao(m, dia, dia)).filter((v) => v.dia === dia);
	if (!linha || Math.abs(linha.diferenca) < 0.05) throw new Error("Esse dia não tem diferença.");
	await db.cartao_diferencas_explicadas.deleteMany({ where: { loja, dia } });
	await db.cartao_diferencas_explicadas.create({
		data: { loja, dia, diferenca: linha.diferenca, motivo: motivo.trim(), usuario, explicadaEm: new Date() },
	});
}

export async function desfazerExplicacaoCartao(loja: string, dia: string) {
	await db.cartao_diferencas_explicadas.deleteMany({ where: { loja, dia } });
}

/**
 * Duas conferências, só com dados já baixados:
 * - parcelas que a Stone previu pagar num dia cujo arquivo já chegou, sem
 *   pagamento (depósito que não caiu);
 * - por loja e dia, as vendas de cartão do PDV contra as vendas que a
 *   maquininha da loja capturou (venda passada em outra máquina, lançada na
 *   forma errada, cancelada só de um lado…).
 */
export async function getConferenciaCartao(
	de: string,
	ultimoDiaPorMaquina: Map<string, string | null>,
): Promise<ConferenciaCartao> {
	const hoje = dataCivilBrasil(new Date());
	const atrasadas: ParcelaAtrasada[] = [];
	const vendas: DiaVendaCartao[] = [];

	for (const m of MAQUINAS_STONE) {
		const ultimo = ultimoDiaPorMaquina.get(m.stoneCode);
		if (!ultimo) continue;
		const ultimoDia = dataDoDia(ultimo);

		const parcelas = await db.stone_parcelas.findMany({
			where: { stoneCode: m.stoneCode, cancelada: false, pagaEm: null, previstaEm: { lte: ultimoDia } },
			orderBy: { previstaEm: "asc" },
		});
		for (const p of parcelas) {
			atrasadas.push({
				stoneCode: m.stoneCode,
				loja: m.loja,
				titular: m.titular,
				previstaEm: dataCivilISO(p.previstaEm),
				vendaEm: p.capturaEm ? dataCivilISO(dataCivilBrasil(p.capturaEm)) : null,
				tipo: p.tipo,
				parcela: p.parcela,
				parcelas: p.parcelas,
				bruto: p.bruto,
				liquido: p.liquido,
				diasAtraso: Math.round((hoje.getTime() - p.previstaEm.getTime()) / 86_400_000),
			});
		}

		if (ultimo < de) continue;
		vendas.push(...(await compararVendasCartao(m, de, ultimo)));
	}

	// Diferenças que o usuário já explicou (só valem para o mesmo valor).
	const explicadas = vendas.length
		? await db.cartao_diferencas_explicadas.findMany({
				where: { dia: { in: [...new Set(vendas.map((v) => v.dia))] } },
			})
		: [];
	for (const v of vendas) {
		const e = explicadas.find((x) => x.loja === v.loja && x.dia === v.dia);
		if (!e) continue;
		const vale = Math.abs(e.diferenca - v.diferenca) < 0.05;
		v.explicacao = { motivo: e.motivo, usuario: e.usuario, diferenca: e.diferenca, vale };
	}

	return {
		atrasadas,
		vendas: vendas.sort((a, b) => b.dia.localeCompare(a.dia) || a.loja.localeCompare(b.loja)),
	};
}

// ---------------------------------------------------------------------------
// Pix e boletos (extrato do Inter)
// ---------------------------------------------------------------------------

/**
 * O pix que o usuário lançava à mão é o total de créditos do dia na conta do
 * Inter (pix e boleto), menos o que não é venda. Aqui cada crédito do extrato
 * aparece marcado; o usuário desmarca o que não é venda (`inter_excluidos`) e
 * confirma: entra uma receita `pix` na loja da conta (Matriz → QI), marcada com
 * `origem_inter = "CONTA|YYYY-MM-DD"`. O valor é recalculado no servidor a
 * partir do extrato, nunca vem do formulário.
 */

export type CreditoPix = CreditoInter & {
	/** Desmarcado: não entra na receita. */
	excluido: boolean;
	/** Pago por um CNPJ do próprio grupo: provável transferência entre contas. */
	proprio: boolean;
};

export type DiaPix = {
	conta: string;
	loja: string;
	titular: string;
	dia: string;
	creditos: CreditoPix[];
	/** Soma dos créditos marcados. */
	valor: number;
	status: "pendente" | "lancada" | "manual";
	valorLancado: number | null;
	/** Pix digitado à mão no dia, na loja da conta. */
	valorDigitado: number;
};

export type ResultadoPix = { dias: DiaPix[]; erros: string[] };

const origemInter = (conta: string, dia: string) => `${conta}|${dia}`;

/** CNPJs das empresas do grupo (contas do Inter cadastradas no ERP). */
async function cnpjsProprios() {
	const r = (await db.$runCommandRaw({
		find: "contas_inter",
		filter: {},
		projection: { cnpj: 1 },
		batchSize: 1000,
	})) as unknown as { cursor: { firstBatch: { cnpj?: string }[] } };
	return new Set(r.cursor.firstBatch.map((c) => (c.cnpj ?? "").replace(/\D/g, "")).filter(Boolean));
}

export type ExtratosInter = { porConta: Record<string, CreditoInter[]>; erros: string[] };

/**
 * Lê o extrato de todas as contas uma vez só (o Inter limita as chamadas), para
 * a lista de pix e a conferência usarem o mesmo.
 */
export async function lerExtratosInter(de: string, ate: string): Promise<ExtratosInter> {
	const erros: string[] = [];
	const porConta: Record<string, CreditoInter[]> = {};
	if (ate < de) return { porConta, erros };
	await Promise.all(
		CONTAS_INTER.map(async (c) => {
			if (!interConfigurado(c.conta)) {
				erros.push(`Inter ${c.conta}: sem credenciais no servidor`);
				return;
			}
			try {
				porConta[c.conta] = await creditosInter(c.conta, de, ate);
			} catch (e) {
				erros.push(e instanceof Error ? e.message : String(e));
			}
		}),
	);
	return { porConta, erros };
}

/** Créditos do Inter por conta e dia, de `de` a `ate` (`YYYY-MM-DD`), mais recentes primeiro. */
export async function getDiasPix(de: string, ate: string, lidos: ExtratosInter): Promise<ResultadoPix> {
	const erros = [...lidos.erros];
	if (ate < de) return { dias: [], erros };
	const contas = CONTAS_INTER.filter((c) => lidos.porConta[c.conta]);
	const extratos = contas.map((c) => lidos.porConta[c.conta].filter((x) => x.dia >= de && x.dia <= ate));
	const [proprios, excluidos, receitas] = await Promise.all([
		cnpjsProprios(),
		db.inter_excluidos.findMany({ where: { dia: { gte: de, lte: ate } } }),
		db.receitas.findMany({
			where: { conta: "pix", data: { gte: dataDoDia(de), lt: somarDiasCivil(dataDoDia(ate), 1) } },
			select: { valor: true, loja: true, data: true, origem_inter: true },
		}),
	]);

	const excluidosSet = new Set(excluidos.map((e) => `${e.conta}|${e.idTransacao}`));
	const lancadas = new Map<string, number>();
	const digitado = new Map<string, number>();
	for (const r of receitas) {
		if (r.origem_inter) lancadas.set(r.origem_inter, (lancadas.get(r.origem_inter) ?? 0) + Number(r.valor || 0));
		else if (r.data && r.loja) {
			const k = `${r.loja}|${r.data.toISOString().slice(0, 10)}`;
			digitado.set(k, (digitado.get(k) ?? 0) + Number(r.valor || 0));
		}
	}

	const dias: DiaPix[] = [];
	contas.forEach((c, i) => {
		const porDia = new Map<string, CreditoPix[]>();
		for (const cr of extratos[i]) {
			const lista = porDia.get(cr.dia) ?? [];
			lista.push({
				...cr,
				excluido: excluidosSet.has(`${c.conta}|${cr.id}`),
				proprio: proprios.has(cr.cpfCnpjPagador),
			});
			porDia.set(cr.dia, lista);
		}
		for (const [dia, creditos] of porDia) {
			const origem = origemInter(c.conta, dia);
			const lancado = lancadas.get(origem);
			const valorDigitado = arredondar(digitado.get(`${c.loja}|${dia}`) ?? 0);
			dias.push({
				conta: c.conta,
				loja: c.loja,
				titular: c.titular,
				dia,
				// Como no extrato do Inter: do mais recente para o mais antigo.
				creditos: creditos.sort((a, b) => b.inclusao.localeCompare(a.inclusao)),
				valor: arredondar(creditos.filter((x) => !x.excluido).reduce((s, x) => s + x.valor, 0)),
				status: lancado != null ? "lancada" : valorDigitado > 0 ? "manual" : "pendente",
				valorLancado: lancado ?? null,
				valorDigitado,
			});
		}
	});
	dias.sort((a, b) => b.dia.localeCompare(a.dia) || a.loja.localeCompare(b.loja));
	return { dias, erros };
}

/**
 * Lança (ou atualiza) a receita de pix de uma conta num dia. `excluir` são os
 * ids dos créditos desmarcados; `null` mantém os desmarcados que já existem
 * (usado no "confirmar todos").
 */
export async function confirmarPix(conta: string, dia: string, excluir: string[] | null) {
	const c = CONTAS_INTER.find((x) => x.conta === conta);
	if (!c) throw new Error(`Conta do Inter desconhecida: ${conta}`);
	const creditos = await creditosInter(conta, dia, dia);
	const doDia = creditos.filter((x) => x.dia === dia);

	if (excluir) {
		const ids = new Set(excluir);
		await db.inter_excluidos.deleteMany({ where: { conta, dia } });
		const novos = doDia.filter((x) => ids.has(x.id));
		if (novos.length) {
			await db.inter_excluidos.createMany({
				data: novos.map((x) => ({
					conta,
					dia,
					idTransacao: x.id,
					valor: x.valor,
					descricao: x.descricao || x.titulo,
					excluidoEm: new Date(),
				})),
			});
		}
	}
	const excluidos = new Set(
		(await db.inter_excluidos.findMany({ where: { conta, dia }, select: { idTransacao: true } })).map((e) => e.idTransacao),
	);
	const valor = arredondar(doDia.filter((x) => !excluidos.has(x.id)).reduce((s, x) => s + x.valor, 0));

	const origem = origemInter(conta, dia);
	const existente = await db.receitas.findFirst({ where: { origem_inter: origem } });
	if (existente) {
		if (valor > 0) await db.receitas.update({ where: { id: existente.id }, data: { valor } });
		else await db.receitas.delete({ where: { id: existente.id } });
		return;
	}
	if (valor <= 0) throw new Error("Nada marcado para lançar.");
	await db.receitas.create({
		data: { conta: "pix", descricao: "pix", valor, loja: c.loja, data: dataDoDia(dia), origem_inter: origem },
	});
}

// ---------------------------------------------------------------------------
// Conferência do pix e dos boletos: o que devia ter chegado e não chegou
// ---------------------------------------------------------------------------


export type PixNaoEncontrado = {
	conta: string;
	loja: string;
	vendaNumero: number | null;
	/** `YYYY-MM-DD` */
	dia: string;
	/** `hh:mm` */
	hora: string;
	/** qr = cobrado pelo QR do PDV (tem txid); antecipado = o cliente fez o pix antes, na chave. */
	forma: "qr" | "antecipado";
	valor: number;
	pagador: string | null;
};

export type ResumoPixConta = {
	conta: string;
	lojas: string[];
	qr: { total: number; achados: number; valor: number };
	antecipado: { total: number; achados: number; valor: number };
	/** Boletos/cobranças que o PDV deu como recebidos no período, e quantos estão no extrato. */
	recebidos: { total: number; achados: number };
};

/** Pagamento achado no extrato para uma cobrança que o PDV diz estar vencida. */
export type PagamentoAchado = {
	/**
	 * pdv_desatualizado: o próprio boleto/pix da cobrança foi pago (pelo nosso
	 * número ou txid), e o PDV não atualizou; pago_por_fora: o cliente pagou o
	 * mesmo valor direto na chave; mesmo_valor: há um pix do mesmo valor, de
	 * quem não dá para saber se é o cliente.
	 */
	como: "pdv_desatualizado" | "pago_por_fora" | "mesmo_valor";
	dia: string;
	hora: string;
	valor: number;
	pagador: string;
	/** Pago em vários pix (pago_por_fora): cada um; `valor` é a soma e dia/hora, o último. */
	partes?: { dia: string; hora: string; valor: number }[];
};

export type CobrancaAtrasada = {
	conta: string;
	pagamento: PagamentoAchado | null;
	loja: string;
	cliente: string | null;
	vendaNumero: number | null;
	parcela: number;
	parcelas: number;
	/** `YYYY-MM-DD` */
	vencimento: string;
	valor: number;
	situacao: string;
	tipo: string;
};

/**
 * Pix antecipado achado fora da regra exata: diferença de centavos, pago em
 * partes, pelo nome, bem antes da venda (encomenda), ou pelo CPF/CNPJ do cliente
 * (pago depois da venda, ou um pix só para várias vendas).
 */
export type ComoAchado = "diferenca" | "partes" | "antes" | "documento";

export type PixAchadoAproximado = {
	conta: string;
	loja: string;
	vendaNumero: number | null;
	dia: string;
	hora: string;
	valor: number;
	pagador: string | null;
	como: ComoAchado;
	creditos: { dia: string; hora: string; valor: number; pagador: string }[];
	/** Soma dos créditos − valor da venda (ou das vendas pagas juntas num pix só). */
	diferenca: number;
};

/** Cobrança que o PDV marcou como recebida e não aparece no extrato. */
export type CobrancaSemExtrato = {
	conta: string;
	loja: string;
	cliente: string | null;
	vendaNumero: number | null;
	parcela: number;
	parcelas: number;
	vencimento: string;
	valor: number;
	tipo: string;
};

export type ConferenciaPix = {
	resumo: ResumoPixConta[];
	recebidosSemExtrato: CobrancaSemExtrato[];
	naoEncontrados: PixNaoEncontrado[];
	achadosAproximados: PixAchadoAproximado[];
	cobrancas: CobrancaAtrasada[];
};

type VendaPixPdv = {
	loja: string;
	numero?: number | null;
	criadaEm: DataBruta;
	forma: string;
	total: number;
	creditoUsado?: number | null;
	pagamentos?: { forma: string; valor: number }[] | null;
	pixTxid?: string | null;
	pixPagador?: string | null;
	clienteCpfCnpj?: string | null;
	pixConferidoEm?: DataBruta;
};

type CobrancaPdv = {
	loja: string;
	conta?: string | null;
	txid?: string | null;
	nossoNumero?: string | null;
	criadaEm?: DataBruta;
	recebidoEm?: DataBruta;
	tipo?: string | null;
	situacao: string;
	valor: number;
	vencimento: DataBruta;
	vendaNumero?: number | null;
	parcela?: number | null;
	parcelas?: number | null;
	clienteNome?: string | null;
};

function partesDaVenda(v: VendaPixPdv) {
	if (v.pagamentos?.length) return v.pagamentos;
	return [{ forma: v.forma, valor: Number(v.total || 0) - Number(v.creditoUsado || 0) }];
}

/** Diferença máxima para casar um antecipado digitado com centavos errados. */
const DIFERENCA_PIX_TOLERADA = 1;

const PALAVRAS_DE_LIGACAO = new Set(["DE", "DA", "DO", "DAS", "DOS", "E"]);

/** Palavras de um nome, sem acento, sem número e sem "de/da/dos". */
function palavrasDoNome(nome: string) {
	return nome
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toUpperCase()
		.replace(/[^A-Z ]/g, " ")
		.split(/\s+/)
		.filter((p) => p.length >= 1 && !PALAVRAS_DE_LIGACAO.has(p));
}

/**
 * O nome que o vendedor digitou bate com o pagador do extrato: o primeiro nome
 * igual e, se ele digitou mais de um nome, mais um em comum ("Maria das Graças"
 * não casa com qualquer Maria).
 */
function mesmoPagador(digitado: string, doExtrato: string) {
	// Sem espaços, para "D G Odontologia" casar com "DG Odontologia".
	const juntas = (n: string) => palavrasDoNome(n).join("");
	const [ja, jb] = [juntas(digitado), juntas(doExtrato)];
	if (ja.length >= 10 && jb.slice(0, 10) === ja.slice(0, 10)) return true;
	const a = palavrasDoNome(digitado);
	const b = new Set(palavrasDoNome(doExtrato));
	if (!a.length || !b.size || !b.has(a[0])) return false;
	return a.length === 1 || a.slice(1).some((p) => b.has(p));
}

const PARTE_COM_PARENTESES = /(?:R\$|\$)?\s*(\d[\d.]*(?:,\d+)?)\s*\(([^)]+)\)/gi;
// O nome vai até o próximo "valor de" (com "e", vírgula ou "+" no meio) ou o fim.
const PARTE_COM_DE =
	/(?:R\$|\$)?\s*(\d[\d.]*(?:,\d+)?)\s*d[eao]\s+(.+?)(?=\s*(?:\se\s|[,;+/])?\s*(?:R\$|\$)?\s*\d[\d.]*(?:,\d+)?\s*d[eao]\s|\s*$)/gi;

/**
 * Vários pix numa venda, digitados pelo caixa no campo do pagador:
 * "$24,00 (WESLEY) $150,00 (LUCELENA) R$ 150 (ROSA MARIA)" ou
 * "500,00 de Mercado da Bebida e 24,40 de Wesley Alves". Devolve cada parte com
 * valor e nome; menos de duas partes não é nenhum desses formatos.
 */
export function partesDoPagador(texto: string | null | undefined): { valor: number; nome: string }[] {
	if (!texto) return [];
	const comParenteses = lerPartes(texto, PARTE_COM_PARENTESES);
	return comParenteses.length ? comParenteses : lerPartes(texto, PARTE_COM_DE);
}

function lerPartes(texto: string, formato: RegExp): { valor: number; nome: string }[] {
	const partes: { valor: number; nome: string }[] = [];
	for (const m of texto.matchAll(formato)) {
		const bruto = m[1];
		// "150,000" é 150 com um zero a mais: a vírgula é a decimal; os pontos, milhar.
		const valor = bruto.includes(",") ? Number(bruto.replaceAll(".", "").replace(",", ".")) : Number(bruto);
		const nome = m[2].trim();
		if (Number.isFinite(valor) && valor > 0 && nome) partes.push({ valor: arredondar(valor), nome });
	}
	return partes.length >= 2 ? partes : [];
}

/** Até 4 itens (créditos ou vendas) que somam exatamente `alvo`: pago em partes, ou várias vendas num pix só. */
function somaExata<T extends { valor: number }>(lista: T[], alvo: number, minimo = 2): T[] | null {
	const alvoCentavos = Math.round(alvo * 100);
	const valores = lista.map((x) => Math.round(x.valor * 100));
	function busca(inicio: number, resto: number, escolhidos: number[]): number[] | null {
		if (resto === 0 && escolhidos.length >= minimo) return escolhidos;
		if (escolhidos.length === 4 || resto <= 0) return null;
		for (let i = inicio; i < valores.length; i++) {
			const r = busca(i + 1, resto - valores[i], [...escolhidos, i]);
			if (r) return r;
		}
		return null;
	}
	const r = busca(0, alvoCentavos, []);
	return r ? r.map((i) => lista[i]) : null;
}

/** Sobrenomes (todas as palavras menos a primeira, de 3 letras ou mais) em comum. */
function mesmaFamilia(a: string, b: string) {
	const sobrenomes = (n: string) => palavrasDoNome(n).slice(1).filter((p) => p.length >= 3);
	const deB = new Set(sobrenomes(b));
	return sobrenomes(a).some((p) => deB.has(p));
}

/** Quantos minutos separam dois créditos do extrato (`inclusao` em Brasília). */
const minutosEntre = (a: CreditoInter, b: CreditoInter) =>
	Math.abs(Date.parse(a.inclusao.replace(" ", "T")) - Date.parse(b.inclusao.replace(" ", "T"))) / 60_000;

/** Até quantos minutos do pix do cliente um parente pode ter pago o resto. */
const MINUTOS_PARTE_DA_FAMILIA = 60;

const distanciaDias = (a: string, b: string) => Math.abs(dataDoDia(a).getTime() - dataDoDia(b).getTime()) / 86_400_000;

/**
 * Cada pix que o PDV registrou de `de` a `ate` tem que estar no extrato da conta
 * da loja: o do QR pelo txid (exato); o antecipado pelo valor, num crédito ainda
 * não usado de até `DIAS_ANTES_PIX_ANTECIPADO` dias antes da venda a um dia
 * depois. `lidos` precisa cobrir esses dias antes de `de`. Mais os boletos e
 * cobranças pix do PDV vencidos e não pagos.
 */
export async function getConferenciaPix(de: string, ate: string, lidos: ExtratosInter): Promise<ConferenciaPix> {
	const resumo: ResumoPixConta[] = [];
	const naoEncontrados: PixNaoEncontrado[] = [];
	const achadosAproximados: PixAchadoAproximado[] = [];
	const hoje = dataCivilISO(dataCivilBrasil(new Date()));

	const [vendas, cobrancasPdv] = await Promise.all([
		ate < de
			? Promise.resolve([] as VendaPixPdv[])
			: consultar<VendaPixPdv>("vendas", [
					{
						$match: {
							criadaEm: {
								$gte: dataMongo(new Date(dataDoDia(de).getTime() + 3 * 3600_000)),
								$lt: dataMongo(new Date(somarDiasCivil(dataDoDia(ate), 1).getTime() + 3 * 3600_000)),
							},
							canceladaEm: null, // null também pega o campo ausente
							$or: [{ forma: { $in: ["pix", "antecipado"] } }, { "pagamentos.forma": { $in: ["pix", "antecipado"] } }],
						},
					},
					{
						$project: {
							loja: 1,
							numero: 1,
							criadaEm: 1,
							forma: 1,
							total: 1,
							creditoUsado: 1,
							pagamentos: 1,
							pixTxid: 1,
							pixPagador: 1,
							clienteCpfCnpj: 1,
							pixConferidoEm: 1,
						},
					},
				]),
		consultar<CobrancaPdv>("cobrancas", [
			{
				$match: {
					$or: [
						{ situacao: "ATRASADO" },
						// Expirado: não pode mais ser pago; só os do período, para não arrastar o histórico.
						{ situacao: "EXPIRADO", vencimento: { $gte: dataMongo(dataDoDia(de)) } },
						// Recebidos: os que venceram ou foram recebidos no período, para achar no extrato.
						{
							situacao: "RECEBIDO",
							$or: [
								{ vencimento: { $gte: dataMongo(dataDoDia(de)) } },
								{ recebidoEm: { $gte: dataMongo(dataDoDia(de)) } },
							],
						},
					],
				},
			},
			{ $lookup: { from: "vendas", localField: "vendaId", foreignField: "_id", as: "venda" } },
			{
				$project: {
					loja: 1,
					tipo: 1,
					situacao: 1,
					valor: 1,
					vencimento: 1,
					vendaNumero: 1,
					parcela: 1,
					parcelas: 1,
					conta: 1,
					txid: 1,
					nossoNumero: 1,
					criadaEm: 1,
					recebidoEm: 1,
					clienteNome: { $arrayElemAt: ["$venda.clienteNome", 0] },
				},
			},
		]),
	]);

	const diaDe = (v: DataBruta) => {
		const d = lerData(v);
		return d ? dataCivilISO(dataCivilBrasil(d)) : null;
	};
	const cobs = cobrancasPdv.map((k) => ({
		conta: k.conta || CONTA_INTER_DA_LOJA[k.loja] || "",
		loja: k.loja,
		situacao: k.situacao,
		tipo: k.tipo === "pix" ? "pix" : "boleto",
		valor: Number(k.valor || 0),
		vencimento: diaDe(k.vencimento) ?? "",
		criadaEm: diaDe(k.criadaEm),
		recebidoEm: diaDe(k.recebidoEm),
		txid: k.txid?.trim() || null,
		nossoNumero: k.nossoNumero?.trim() || null,
		cliente: k.clienteNome?.trim() || null,
		vendaNumero: k.vendaNumero ?? null,
		parcela: k.parcela ?? 1,
		parcelas: k.parcelas ?? 1,
	}));
	const cobrancas: CobrancaAtrasada[] = [];
	const recebidosSemExtrato: CobrancaSemExtrato[] = [];
	const comoAtrasada = (k: (typeof cobs)[number], pagamento: PagamentoAchado | null): CobrancaAtrasada => ({
		conta: k.conta,
		pagamento,
		loja: k.loja,
		cliente: k.cliente,
		vendaNumero: k.vendaNumero,
		parcela: k.parcela,
		parcelas: k.parcelas,
		vencimento: k.vencimento,
		valor: k.valor,
		situacao: k.situacao,
		tipo: k.tipo,
	});
	const pagamentoDe = (como: PagamentoAchado["como"], x: CreditoInter): PagamentoAchado => ({
		como,
		dia: x.dia,
		hora: x.inclusao.slice(11, 16),
		valor: x.valor,
		pagador: x.pagador,
	});

	for (const c of CONTAS_INTER) {
		const creditos = lidos.porConta[c.conta];
		if (!creditos) continue;
		const lojas = Object.entries(CONTA_INTER_DA_LOJA)
			.filter(([, conta]) => conta === c.conta)
			.map(([loja]) => loja);
		const r: ResumoPixConta = {
			conta: c.conta,
			lojas,
			qr: { total: 0, achados: 0, valor: 0 },
			antecipado: { total: 0, achados: 0, valor: 0 },
			recebidos: { total: 0, achados: 0 },
		};
		const porTxid = new Map(creditos.filter((x) => x.txid).map((x) => [x.txid, x]));
		const usados = new Set<string>();
		const antecipados: { v: VendaPixPdv; valor: number; dia: string; hora: string }[] = [];

		const daConta = vendas
			.filter((v) => CONTA_INTER_DA_LOJA[v.loja] === c.conta)
			.map((v) => ({ v, instante: lerData(v.criadaEm) }))
			.filter((x): x is { v: VendaPixPdv; instante: Date } => x.instante != null)
			.sort((a, b) => a.instante.getTime() - b.instante.getTime());

		for (const { v, instante } of daConta) {
			const dia = dataCivilISO(dataCivilBrasil(instante));
			const hora = instante.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
			for (const p of partesDaVenda(v)) {
				const valor = arredondar(Number(p.valor || 0));
				if (!(valor > 0)) continue;
				if (p.forma === "pix") {
					r.qr.total++;
					r.qr.valor += valor;
					const credito = v.pixTxid ? porTxid.get(v.pixTxid) : undefined;
					if (credito) {
						r.qr.achados++;
						usados.add(credito.id);
					} else {
						naoEncontrados.push({
							conta: c.conta,
							loja: v.loja,
							vendaNumero: v.numero ?? null,
							dia,
							hora,
							forma: "qr",
							valor,
							pagador: null,
						});
					}
				} else if (p.forma === "antecipado") {
					antecipados.push({ v, valor, dia, hora });
				}
			}
		}

		// Boletos e cobranças do PDV: o pagamento do próprio boleto (nosso número) ou
		// do pix da cobrança (txid) é exato. Vem antes do antecipado, para ele não
		// tomar esse crédito.
		const porNossoNumero = new Map(creditos.filter((x) => x.nossoNumero).map((x) => [x.nossoNumero, x]));
		const vencidosAbertos: (typeof cobs)[number][] = [];
		// O PDV gravou alguns boletos sem o nosso número (o Inter devolveu a linha
		// antes dele). Esses procuram um boleto pago do mesmo valor, no nome do
		// cliente, perto do vencimento ou do recebimento — e que não seja de outra
		// cobrança conhecida.
		const nossosNumerosConhecidos = new Set(cobs.map((k) => k.nossoNumero).filter(Boolean));
		const boletoSemNumero = (k: (typeof cobs)[number]) => {
			if (k.tipo !== "boleto" || k.nossoNumero || !k.cliente) return undefined;
			const ref = k.recebidoEm ?? k.vencimento;
			if (!ref) return undefined;
			const desde = dataCivilISO(somarDiasCivil(dataDoDia(ref), -30));
			const ate = dataCivilISO(somarDiasCivil(dataDoDia(ref), 5));
			return creditos.find(
				(x) =>
					!usados.has(x.id) &&
					x.nossoNumero &&
					!nossosNumerosConhecidos.has(x.nossoNumero) &&
					x.dia >= desde &&
					x.dia <= ate &&
					Math.abs(x.valor - k.valor) < 0.01 &&
					mesmoPagador(k.cliente!, x.pagador || x.descricao),
			);
		};
		for (const k of cobs.filter((k) => k.conta === c.conta)) {
			const x =
				(k.txid && porTxid.get(k.txid)) ||
				(k.nossoNumero && porNossoNumero.get(k.nossoNumero)) ||
				boletoSemNumero(k) ||
				undefined;
			if (x) usados.add(x.id);
			if (k.situacao === "RECEBIDO") {
				const referencia = k.recebidoEm ?? k.vencimento;
				const noPeriodo = (d: string | null | undefined) => d != null && d >= de && d <= ate;
				if (!noPeriodo(referencia) && !noPeriodo(x?.dia)) continue;
				r.recebidos.total++;
				if (x) r.recebidos.achados++;
				else
					recebidosSemExtrato.push({
						conta: k.conta,
						loja: k.loja,
						cliente: k.cliente,
						vendaNumero: k.vendaNumero,
						parcela: k.parcela,
						parcelas: k.parcelas,
						vencimento: k.vencimento,
						valor: k.valor,
						tipo: k.tipo,
					});
			} else if (k.vencimento && k.vencimento < hoje) {
				if (x) cobrancas.push(comoAtrasada(k, pagamentoDe("pdv_desatualizado", x)));
				else vencidosAbertos.push(k);
			}
		}

		// Depois dos QR, para um antecipado não roubar o crédito de um pix com txid.
		// Várias passadas, da regra mais segura para a mais solta, para a mais solta não
		// tomar um crédito que casa exatamente com outra venda.
		const janela = (dia: string, antes: number) => ({
			desde: dataCivilISO(somarDiasCivil(dataDoDia(dia), -antes)),
			ate: dataCivilISO(somarDiasCivil(dataDoDia(dia), 1)),
		});
		const livres = (dia: string, antes: number) => {
			const j = janela(dia, antes);
			return creditos.filter((x) => !usados.has(x.id) && x.dia >= j.desde && x.dia <= j.ate);
		};
		// Primeiro o pix direto na chave (sem txid), depois o mais perto do dia da venda.
		const ordem = (dia: string) => (x: CreditoInter, y: CreditoInter) =>
			Number(Boolean(x.txid)) - Number(Boolean(y.txid)) || distanciaDias(x.dia, dia) - distanciaDias(y.dia, dia);

		let restantes = antecipados;
		const casar = (
			a: (typeof antecipados)[number],
			como: ComoAchado | null,
			usadosAgora: CreditoInter[],
			valorPago = a.valor,
		) => {
			for (const x of usadosAgora) usados.add(x.id);
			r.antecipado.achados++;
			if (!como) return;
			achadosAproximados.push({
				conta: c.conta,
				loja: a.v.loja,
				vendaNumero: a.v.numero ?? null,
				dia: a.dia,
				hora: a.hora,
				valor: a.valor,
				pagador: a.v.pixPagador?.trim() || null,
				como,
				creditos: usadosAgora.map((x) => ({ dia: x.dia, hora: x.inclusao.slice(11, 16), valor: x.valor, pagador: x.pagador })),
				diferenca: arredondar(usadosAgora.reduce((t, x) => t + x.valor, 0) - valorPago),
			});
		};

		// 0. Pelo CPF/CNPJ do cliente da venda, igual ao de quem pagou: é a mesma pessoa,
		//    então vale também o pix feito até 30 dias depois. Primeiro o mesmo valor
		//    perto da venda, depois o mesmo valor mais tarde (para uma venda não paga não
		//    tomar o pix da seguinte), depois um pix só para várias vendas, depois em partes.
		const documentoDe = (a: (typeof antecipados)[number]) => (a.v.clienteCpfCnpj ?? "").replace(/\D/g, "");
		const doDocumento = (a: (typeof antecipados)[number], diasDepois: number) => {
			const doc = documentoDe(a);
			if (!doc) return [];
			const desde = dataCivilISO(somarDiasCivil(dataDoDia(a.dia), -DIAS_ANTES_PIX_ANTECIPADO));
			const limite = dataCivilISO(somarDiasCivil(dataDoDia(a.dia), diasDepois));
			return creditos
				.filter(
					(x) =>
						!usados.has(x.id) &&
						!x.txid &&
						!x.nossoNumero &&
						x.cpfCnpjPagador === doc &&
						x.dia >= desde &&
						x.dia <= limite,
				)
				.sort(ordem(a.dia));
		};
		for (const diasDepois of [1, DIAS_DEPOIS_PIX_PELO_DOCUMENTO]) {
			restantes = restantes.filter((a) => {
				const x = doDocumento(a, diasDepois).find((x) => Math.abs(x.valor - a.valor) < 0.01);
				if (!x) return true;
				casar(a, diasDepois === 1 ? null : "documento", [x]);
				return false;
			});
		}
		const pagasJuntas = new Set<(typeof antecipados)[number]>();
		for (const a of restantes) {
			if (pagasJuntas.has(a)) continue;
			for (const x of doDocumento(a, DIAS_DEPOIS_PIX_PELO_DOCUMENTO)) {
				const outras = restantes.filter(
					(b) =>
						b !== a &&
						!pagasJuntas.has(b) &&
						documentoDe(b) === documentoDe(a) &&
						doDocumento(b, DIAS_DEPOIS_PIX_PELO_DOCUMENTO).includes(x),
				);
				const resto = somaExata(outras.slice(0, 12), x.valor - a.valor, 1);
				if (!resto) continue;
				for (const b of [a, ...resto]) {
					casar(b, "documento", [x], x.valor);
					pagasJuntas.add(b);
				}
				break;
			}
		}
		restantes = restantes.filter((a) => {
			if (pagasJuntas.has(a)) return false;
			const partes = somaExata(doDocumento(a, DIAS_DEPOIS_PIX_PELO_DOCUMENTO).slice(0, 12), a.valor);
			if (!partes) return true;
			casar(a, "documento", partes);
			return false;
		});

		// 1. Mesmo valor, de até 7 dias antes a um dia depois.
		restantes = restantes.filter((a) => {
			const x = livres(a.dia, DIAS_ANTES_PIX_ANTECIPADO)
				.filter((x) => Math.abs(x.valor - a.valor) < 0.01)
				.sort(ordem(a.dia))[0];
			if (!x) return true;
			casar(a, null, [x]);
			return false;
		});
		// 2. Diferença de até R$ 1 (centavos digitados errado), na mesma janela.
		restantes = restantes.filter((a) => {
			const x = livres(a.dia, DIAS_ANTES_PIX_ANTECIPADO)
				.filter((x) => Math.abs(x.valor - a.valor) <= DIFERENCA_PIX_TOLERADA)
				.sort((x, y) => Math.abs(x.valor - a.valor) - Math.abs(y.valor - a.valor) || ordem(a.dia)(x, y))[0];
			if (!x) return true;
			casar(a, "diferenca", [x]);
			return false;
		});
		// 3. Vários pix escritos no campo do pagador ("$24 (WESLEY) $150 (LUCELENA)"
		//    ou "500 de MERCADO e 24,40 de WESLEY"):
		//    cada parte é um crédito do mesmo valor, de preferência no nome dela.
		//    Só vale se as partes somam a venda e todas foram achadas.
		restantes = restantes.filter((a) => {
			const partes = partesDoPagador(a.v.pixPagador);
			if (!partes.length) return true;
			const soma = partes.reduce((t, p) => t + p.valor, 0);
			if (Math.abs(soma - a.valor) > DIFERENCA_PIX_TOLERADA) return true;
			const achados: CreditoInter[] = [];
			const tomados = new Set<string>();
			for (const p of partes) {
				const candidatos = (antes: number) =>
					livres(a.dia, antes).filter((x) => !tomados.has(x.id) && Math.abs(x.valor - p.valor) < 0.01);
				const x =
					candidatos(DIAS_ANTES_PIX_PELO_NOME)
						.filter((x) => mesmoPagador(p.nome, x.pagador))
						.sort(ordem(a.dia))[0] ?? candidatos(DIAS_ANTES_PIX_ANTECIPADO).sort(ordem(a.dia))[0];
				if (!x) return true;
				tomados.add(x.id);
				achados.push(x);
			}
			casar(a, "partes", achados);
			return false;
		});
		// 4. Pelo nome de quem pagou: perto da venda, em partes que somam o valor;
		//    senão um pix de até 30 dias antes (encomenda) ou partes nesse período.
		restantes = restantes.filter((a) => {
			const nome = a.v.pixPagador?.trim();
			if (!nome) return true;
			const doPagador = (antes: number) =>
				livres(a.dia, antes)
					.filter((x) => mesmoPagador(nome, x.pagador))
					.sort(ordem(a.dia));
			const doCliente = doPagador(DIAS_ANTES_PIX_ANTECIPADO);
			const perto = somaExata(doCliente.slice(0, 12), a.valor);
			if (perto) {
				casar(a, "partes", perto);
				return false;
			}
			// O resto pago por um parente (mesmo sobrenome de quem pagou) logo em seguida.
			for (const x of doCliente) {
				const parentes = livres(a.dia, DIAS_ANTES_PIX_ANTECIPADO).filter(
					(y) =>
						y.id !== x.id &&
						!y.txid &&
						minutosEntre(x, y) <= MINUTOS_PARTE_DA_FAMILIA &&
						mesmaFamilia(x.pagador, y.pagador),
				);
				const resto = somaExata(parentes.slice(0, 12), a.valor - x.valor, 1);
				if (resto) {
					casar(a, "partes", [x, ...resto]);
					return false;
				}
			}
			const todos = doPagador(DIAS_ANTES_PIX_PELO_NOME);
			const um = todos.find((x) => Math.abs(x.valor - a.valor) < 0.01);
			if (um) {
				casar(a, "antes", [um]);
				return false;
			}
			const partes = somaExata(todos.slice(0, 12), a.valor);
			if (!partes) return true;
			casar(a, "partes", partes);
			return false;
		});

		for (const a of antecipados) {
			r.antecipado.total++;
			r.antecipado.valor += a.valor;
		}
		for (const a of restantes) {
			// Já conferido no PDV pelo escritório (achou o pix por fora): não é pendência.
			if (lerData(a.v.pixConferidoEm) != null) {
				r.antecipado.achados++;
				continue;
			}
			naoEncontrados.push({
				conta: c.conta,
				loja: a.v.loja,
				vendaNumero: a.v.numero ?? null,
				dia: a.dia,
				hora: a.hora,
				forma: "antecipado",
				valor: a.valor,
				pagador: a.v.pixPagador?.trim() || null,
			});
		}
		// Vencidos sem o próprio pagamento: o cliente pode ter pago o mesmo valor direto
		// na chave, depois de emitida a cobrança. Pelo nome do cliente é forte; só pelo
		// valor (pix sem txid) fica como suspeita.
		for (const k of vencidosAbertos) {
			const desde = k.criadaEm ?? dataCivilISO(somarDiasCivil(dataDoDia(k.vencimento), -DIAS_ANTES_PIX_PELO_NOME));
			const mesmos = creditos.filter(
				(x) => !usados.has(x.id) && Math.abs(x.valor - k.valor) < 0.01 && x.dia >= desde && x.dia <= ate,
			);
			const perto = (x: CreditoInter, y: CreditoInter) => distanciaDias(x.dia, k.vencimento) - distanciaDias(y.dia, k.vencimento);
			const doCliente = (x: CreditoInter) => mesmoPagador(k.cliente ?? "", x.pagador || x.descricao);
			const porNome = k.cliente ? mesmos.filter(doCliente).sort(perto)[0] : undefined;
			if (porNome) {
				usados.add(porNome.id);
				cobrancas.push(comoAtrasada(k, pagamentoDe("pago_por_fora", porNome)));
				continue;
			}
			// O cliente pagou em vários pix na chave (ex.: 361,40 + 100,00) que somam a cobrança.
			const partes = k.cliente
				? somaExata(
						creditos
							.filter((x) => !usados.has(x.id) && !x.txid && x.valor < k.valor && x.dia >= desde && x.dia <= ate && doCliente(x))
							.sort(perto)
							.slice(0, 12),
						k.valor,
					)
				: null;
			if (partes) {
				for (const x of partes) usados.add(x.id);
				const emOrdem = [...partes].sort((a, b) => a.inclusao.localeCompare(b.inclusao));
				const ultimo = emOrdem[emOrdem.length - 1];
				cobrancas.push(
					comoAtrasada(k, {
						...pagamentoDe("pago_por_fora", ultimo),
						valor: arredondar(partes.reduce((t, x) => t + x.valor, 0)),
						partes: emOrdem.map((x) => ({ dia: x.dia, hora: x.inclusao.slice(11, 16), valor: x.valor })),
					}),
				);
				continue;
			}
			const porValor = mesmos.filter((x) => !x.txid).sort(perto)[0];
			if (porValor) usados.add(porValor.id);
			cobrancas.push(comoAtrasada(k, porValor ? pagamentoDe("mesmo_valor", porValor) : null));
		}

		r.qr.valor = arredondar(r.qr.valor);
		r.antecipado.valor = arredondar(r.antecipado.valor);
		resumo.push(r);
	}

	cobrancas.sort((a, b) => a.vencimento.localeCompare(b.vencimento));
	recebidosSemExtrato.sort((a, b) => a.vencimento.localeCompare(b.vencimento));

	naoEncontrados.sort((a, b) => b.dia.localeCompare(a.dia) || b.hora.localeCompare(a.hora));
	achadosAproximados.sort((a, b) => b.dia.localeCompare(a.dia) || b.hora.localeCompare(a.hora));
	return { resumo, naoEncontrados, achadosAproximados, cobrancas, recebidosSemExtrato };
}
