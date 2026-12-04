import { db } from "~/db.server";
import { MAQUINAS_STONE } from "~/lib/stone";
import { parseDataCivilISO, somarDiasCivil } from "~/lib/mes-ano";
import { CONTAS_INTER, creditosInter, interConfigurado, type CreditoInter } from "~/models/inter.server";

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
	const [arquivos, receitas] = await Promise.all([
		db.stone_arquivos.findMany({ where: { data: { gte: de, lte: ate } } }),
		db.receitas.findMany({
			where: { conta: "cartao", data: { gte: dataDoDia(de), lt: somarDiasCivil(dataDoDia(ate), 1) } },
			select: { valor: true, data: true, origem_stone: true },
		}),
	]);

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

/** Créditos do Inter por conta e dia, de `de` a `ate` (`YYYY-MM-DD`), mais recentes primeiro. */
export async function getDiasPix(de: string, ate: string): Promise<ResultadoPix> {
	const erros: string[] = [];
	if (ate < de) return { dias: [], erros };
	const contas = CONTAS_INTER.filter((c) => interConfigurado(c.conta));
	const [proprios, excluidos, receitas, extratos] = await Promise.all([
		cnpjsProprios(),
		db.inter_excluidos.findMany({ where: { dia: { gte: de, lte: ate } } }),
		db.receitas.findMany({
			where: { conta: "pix", data: { gte: dataDoDia(de), lt: somarDiasCivil(dataDoDia(ate), 1) } },
			select: { valor: true, loja: true, data: true, origem_inter: true },
		}),
		Promise.all(
			contas.map((c) =>
				creditosInter(c.conta, de, ate).catch((e) => {
					erros.push(e instanceof Error ? e.message : String(e));
					return [] as CreditoInter[];
				}),
			),
		),
	]);
	for (const c of CONTAS_INTER) if (!interConfigurado(c.conta)) erros.push(`Inter ${c.conta}: sem credenciais no servidor`);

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
