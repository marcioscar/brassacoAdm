import { db } from "~/db.server";
import { parseDataCivilISO, somarDiasCivil } from "~/lib/mes-ano";

/**
 * Caixa das lojas, a partir do PDV (coleções do ERP `fechamentos_caixa` e
 * `movimentos_caixa`, só lidas aqui).
 *
 * - A receita em dinheiro do dia é o `vendasDinheiro` do fechamento: o usuário
 *   confirma e ela vira uma receita `dinheiro` marcada com `origem_caixa`.
 * - Cada sangria (pequena despesa paga com o dinheiro do caixa) pode virar uma
 *   despesa paga, marcada com `origem_sangria`, ou ser ignorada.
 * Nada é lançado sem o usuário confirmar, e confirmar de novo não duplica.
 */

type Bruto = Record<string, unknown> & { _id: { $oid: string } | string };

async function buscar<T = Bruto>(colecao: string, filter: unknown, sort?: unknown): Promise<T[]> {
	const r = (await db.$runCommandRaw({
		find: colecao,
		filter,
		...(sort ? { sort } : {}),
		// Sem batchSize o Mongo devolve só os 101 primeiros documentos.
		batchSize: 100_000,
		// biome-ignore lint: o tipo do Prisma não aceita o filtro genérico.
	} as any)) as unknown as { cursor: { firstBatch: T[] } };
	return r.cursor.firstBatch;
}

function idDe(v: Bruto["_id"]) {
	return typeof v === "string" ? v : v.$oid;
}

function dataDoDia(dia: string) {
	const d = parseDataCivilISO(dia);
	if (!d) throw new Error(`Dia inválido: ${dia}`);
	return d;
}

const chaveCaixa = (loja: string, dia: string) => `${loja}|${dia}`;

type FechamentoBruto = Bruto & {
	loja: string;
	dia: string;
	fechadoEm?: { $date: string };
	fechadoPor?: string;
	abertura?: number;
	vendasDinheiro?: number;
	sangrias?: number;
	suprimentos?: number;
	contado?: number;
	esperado?: number;
	diferenca?: number;
};

type MovimentoBruto = Bruto & {
	loja: string;
	dia: string;
	tipo: string;
	valor: number;
	operador?: string;
	observacao?: string | null;
};

export type SangriaCaixa = {
	id: string;
	valor: number;
	observacao: string;
	operador: string;
	status: "pendente" | "lancada" | "ignorada";
	/** Já existe despesa manual no mesmo dia com o mesmo valor: pode ser a mesma. */
	possivelDuplicata: boolean;
};

export type DiaCaixa = {
	loja: string;
	dia: string;
	fechadoPor: string | null;
	abertura: number;
	vendasDinheiro: number;
	contado: number;
	diferenca: number;
	/** lancada = confirmada aqui; manual = já existe receita em dinheiro digitada. */
	receita: "pendente" | "lancada" | "manual";
	valorLancado: number | null;
	/** Valor lançado foi ajustado à mão, diferente do PDV de propósito. */
	ajustada: boolean;
	sangrias: SangriaCaixa[];
};

/** Fechamentos de caixa de `de` a `ate` (`YYYY-MM-DD`), mais recentes primeiro. */
export async function getDiasCaixa(de: string, ate: string): Promise<DiaCaixa[]> {
	const [fechamentos, movimentos, ignoradas] = await Promise.all([
		buscar<FechamentoBruto>("fechamentos_caixa", { dia: { $gte: de, $lte: ate } }, { fechadoEm: 1 }),
		buscar<MovimentoBruto>("movimentos_caixa", { tipo: "sangria", dia: { $gte: de, $lte: ate } }, { criadoEm: 1 }),
		db.sangrias_ignoradas.findMany({ select: { movimentoId: true } }),
	]);
	const inicio = dataDoDia(de);
	const fim = somarDiasCivil(dataDoDia(ate), 1);
	const [receitas, despesas] = await Promise.all([
		db.receitas.findMany({
			where: { conta: "dinheiro", data: { gte: inicio, lt: fim } },
			select: { valor: true, loja: true, data: true, origem_caixa: true, caixa_ajustado: true },
		}),
		db.despesas.findMany({
			where: { data: { gte: inicio, lt: fim } },
			select: { valor: true, loja: true, data: true, origem_sangria: true },
		}),
	]);

	const receitaPorCaixa = new Map<string, { valor: number; origem: boolean; ajustada: boolean }>();
	for (const r of receitas) {
		if (!r.data || !r.loja) continue;
		const k = chaveCaixa(r.loja, r.data.toISOString().slice(0, 10));
		const atual = receitaPorCaixa.get(k) ?? { valor: 0, origem: false, ajustada: false };
		atual.valor += Number(r.valor || 0);
		atual.origem ||= Boolean(r.origem_caixa);
		atual.ajustada ||= Boolean(r.origem_caixa && r.caixa_ajustado);
		receitaPorCaixa.set(k, atual);
	}
	const sangriasLancadas = new Set(despesas.map((d) => d.origem_sangria).filter(Boolean));
	const despesasManuais = new Set(
		despesas
			.filter((d) => !d.origem_sangria && d.data)
			.map((d) => `${d.data!.toISOString().slice(0, 10)}|${Number(d.valor || 0).toFixed(2)}`),
	);
	const ignoradasSet = new Set(ignoradas.map((i) => i.movimentoId));

	const sangriasPorCaixa = new Map<string, SangriaCaixa[]>();
	for (const m of movimentos) {
		const id = idDe(m._id);
		const k = chaveCaixa(m.loja, m.dia);
		const lista = sangriasPorCaixa.get(k) ?? [];
		lista.push({
			id,
			valor: Number(m.valor || 0),
			observacao: m.observacao?.trim() || "Sangria",
			operador: m.operador ?? "",
			status: sangriasLancadas.has(id) ? "lancada" : ignoradasSet.has(id) ? "ignorada" : "pendente",
			possivelDuplicata: despesasManuais.has(`${m.dia}|${Number(m.valor || 0).toFixed(2)}`),
		});
		sangriasPorCaixa.set(k, lista);
	}

	// Caixa reaberto e fechado de novo: vale o último fechamento (ordenados por fechadoEm).
	const porCaixa = new Map<string, FechamentoBruto>();
	for (const f of fechamentos) porCaixa.set(chaveCaixa(f.loja, f.dia), f);

	return [...porCaixa.values()]
		.map((f): DiaCaixa => {
			const k = chaveCaixa(f.loja, f.dia);
			const lancado = receitaPorCaixa.get(k);
			return {
				loja: f.loja,
				dia: f.dia,
				fechadoPor: f.fechadoPor ?? null,
				abertura: Number(f.abertura || 0),
				vendasDinheiro: Number(f.vendasDinheiro || 0),
				contado: Number(f.contado || 0),
				diferenca: Number(f.diferenca || 0),
				receita: !lancado ? "pendente" : lancado.origem ? "lancada" : "manual",
				valorLancado: lancado?.valor ?? null,
				ajustada: lancado?.ajustada ?? false,
				sangrias: sangriasPorCaixa.get(k) ?? [],
			};
		})
		.sort((a, b) => b.dia.localeCompare(a.dia) || a.loja.localeCompare(b.loja));
}

/** Lança (ou atualiza) a receita em dinheiro do fechamento com o valor do PDV (desfaz um ajuste). */
export async function confirmarReceitaCaixa(loja: string, dia: string) {
	const fechamento = await ultimoFechamento(loja, dia);
	await gravarReceitaCaixa(loja, dia, Number(fechamento.vendasDinheiro || 0), false);
}

/**
 * Lança (ou corrige) a receita em dinheiro com um valor digitado, para quando a
 * loja fechou o caixa errado no PDV. Fica marcada como ajustada.
 */
export async function ajustarReceitaCaixa(loja: string, dia: string, valor: number) {
	if (!Number.isFinite(valor) || valor < 0) throw new Error("Valor inválido.");
	await ultimoFechamento(loja, dia);
	await gravarReceitaCaixa(loja, dia, Math.round(valor * 100) / 100, true);
}

async function ultimoFechamento(loja: string, dia: string) {
	const [fechamento] = await buscar<FechamentoBruto>("fechamentos_caixa", { loja, dia }, { fechadoEm: -1 });
	if (!fechamento) throw new Error(`Caixa ${loja} de ${dia} não está fechado no PDV.`);
	return fechamento;
}

async function gravarReceitaCaixa(loja: string, dia: string, valor: number, ajustada: boolean) {
	const origem = chaveCaixa(loja, dia);
	const existente = await db.receitas.findFirst({ where: { origem_caixa: origem } });
	if (existente) {
		await db.receitas.update({ where: { id: existente.id }, data: { valor, caixa_ajustado: ajustada } });
		return;
	}
	await db.receitas.create({
		data: {
			conta: "dinheiro",
			descricao: "dinheiro",
			valor,
			loja,
			data: dataDoDia(dia),
			origem_caixa: origem,
			caixa_ajustado: ajustada,
		},
	});
}

/** Lança a sangria como despesa paga. Lê o valor do PDV, não da tela. */
export async function confirmarSangria(movimentoId: string, conta: string, tipo: string) {
	const [mov] = await buscar<MovimentoBruto>("movimentos_caixa", {
		_id: { $oid: movimentoId },
		tipo: "sangria",
	});
	if (!mov) throw new Error("Sangria não encontrada no PDV.");
	if (await db.despesas.findFirst({ where: { origem_sangria: movimentoId } })) return;
	const descricao = mov.observacao?.trim() || "Sangria";
	await db.despesas.create({
		data: {
			conta,
			tipo,
			valor: Number(mov.valor || 0),
			descricao,
			fornecedor: `Caixa ${mov.loja}`,
			data: dataDoDia(mov.dia),
			pago: true,
			loja: mov.loja,
			origem_sangria: movimentoId,
		},
	});
	await db.sangrias_ignoradas.deleteMany({ where: { movimentoId } });
}

export async function ignorarSangria(movimentoId: string) {
	if (await db.sangrias_ignoradas.findFirst({ where: { movimentoId } })) return;
	await db.sangrias_ignoradas.create({ data: { movimentoId, ignoradaEm: new Date() } });
}

export async function reverterIgnorarSangria(movimentoId: string) {
	await db.sangrias_ignoradas.deleteMany({ where: { movimentoId } });
}
