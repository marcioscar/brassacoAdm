import { db } from "~/db.server";
import { MAQUINAS_STONE, tipoCartaoStone, type MaquinaStone } from "~/lib/stone";
import {
	dataCivilISO,
	obterHojeDataCivilUTC,
	obterHoraBrasil,
	parseDataCivilISO,
	somarDiasCivil,
} from "~/lib/mes-ano";

/**
 * Integração com a API de Conciliação da Stone (acesso de cliente Stone, só leitura).
 *
 * A Stone publica um arquivo por máquina (StoneCode) e por dia, liberado a
 * partir das 5h do dia seguinte. Cada arquivo traz:
 * - `financialTransactions`: vendas capturadas no dia, com as parcelas, o valor
 *   líquido e a data prevista de pagamento de cada uma;
 * - `financialTransactionsAccounts`: parcelas PAGAS no dia (de vendas antigas);
 * - `payments`: os depósitos que a Stone fez no banco naquele dia.
 *
 * Baixamos os dias em ordem, sem buracos, e gravamos em `stone_parcelas`
 * (uma por parcela) e `stone_arquivos` (um por máquina e dia). Reprocessar um
 * arquivo não duplica nada.
 */

const BASE_URL = "https://conciliation.stone.com.br/v2/merchant";
/** Na primeira vez, quantos dias para trás buscar (cobre o crédito em D+30 com folga). */
const DIAS_INICIAIS = 60;

type ParcelaArquivo = {
	installmentNumber?: number | string;
	grossAmount?: string;
	netAmount?: string;
	previsionPaymentDate?: string;
	paymentDate?: string;
	paymentId?: string | number;
};

type TransacaoArquivo = {
	events?: Record<string, number | string>;
	acquirerTransactionKey?: string;
	captureLocalDateTime?: string;
	accountType?: string;
	numberOfInstallments?: string;
	installments?: ParcelaArquivo[];
};

type ArquivoConciliacao = {
	financialTransactions?: TransacaoArquivo[];
	financialTransactionsAccounts?: TransacaoArquivo[];
	/** Cobranças/créditos da Stone pagos ou descontados no dia (aluguel da máquina…). */
	financialEventAccounts?: {
		eventId?: string | number;
		description?: string;
		type?: string | number;
		paymentDate?: string;
		originalPaymentDate?: string;
		amount?: string | number;
	}[];
	payments?: {
		id?: string | number;
		totalAmount?: string | number;
		favoredBankAccount?: { bankCode?: string; bankBranch?: string; bankAccountNumber?: string };
	}[];
};

/** `YYYYMMDD` → data civil UTC meia-noite. */
function dataStone(valor: string | undefined): Date | null {
	if (!valor || !/^\d{8}/.test(valor)) return null;
	return parseDataCivilISO(`${valor.slice(0, 4)}-${valor.slice(4, 6)}-${valor.slice(6, 8)}`);
}

/** `YYYYMMDDhhmmss` em horário de Brasília → instante real (UTC−3). */
function instanteStone(valor: string | undefined): Date | null {
	if (!valor || !/^\d{14}$/.test(valor)) return null;
	const [y, m, d, h, mi, s] = [0, 4, 6, 8, 10, 12].map((i, k) =>
		Number(valor.slice(i, k === 0 ? 4 : i + 2)),
	);
	return new Date(Date.UTC(y, m - 1, d, h + 3, mi, s));
}

function numero(v: string | number | undefined | null) {
	const n = Number(v ?? 0);
	return Number.isFinite(n) ? n : 0;
}

function chaveDaMaquina(m: MaquinaStone) {
	return process.env[m.chaveEnv]?.trim() || null;
}

/** Último dia cujo arquivo já deve estar disponível: ontem depois das 5h, senão anteontem. */
function ultimoDiaDisponivel(): Date {
	const hoje = obterHojeDataCivilUTC();
	return somarDiasCivil(hoje, obterHoraBrasil() >= 5 ? -1 : -2);
}

type ResultadoDownload =
	| { ok: true; arquivo: ArquivoConciliacao }
	| { ok: false; mensagem: string };

async function baixarArquivo(m: MaquinaStone, chave: string, dia: Date): Promise<ResultadoDownload> {
	const ref = dataCivilISO(dia).replaceAll("-", "");
	let res: Response;
	try {
		res = await fetch(`${BASE_URL}/${m.stoneCode}/conciliation-file/${ref}?layout=2.4`, {
			headers: {
				Authorization: `Basic ${Buffer.from(`${chave}:`).toString("base64")}`,
				"x-user-type": "client",
				Accept: "application/json",
				"Accept-Encoding": "gzip",
			},
			signal: AbortSignal.timeout(120_000),
		});
	} catch (e) {
		return { ok: false, mensagem: `falha de conexão (${e instanceof Error ? e.message : String(e)})` };
	}
	if (res.ok) return { ok: true, arquivo: (await res.json()) as ArquivoConciliacao };
	const corpo = (await res.text()).split(chave).join("[chave]").slice(0, 200);
	return { ok: false, mensagem: `HTTP ${res.status} ${corpo}` };
}

type NovaParcela = {
	stoneCode: string;
	loja: string;
	chave: string;
	parcela: number;
	parcelas: number | null;
	tipo: string | null;
	capturaEm: Date | null;
	bruto: number;
	liquido: number;
	previstaEm: Date;
	pagaEm: Date | null;
	pagamentoId: string | null;
	cancelada: boolean;
};

async function gravarArquivo(m: MaquinaStone, dia: Date, arquivo: ArquivoConciliacao) {
	const capturas = arquivo.financialTransactions ?? [];
	const pagas = arquivo.financialTransactionsAccounts ?? [];
	const novas = new Map<string, NovaParcela>();
	const pagamentos = new Map<string, { pagaEm: Date; pagamentoId: string | null; base: NovaParcela }>();
	const canceladas = new Set<string>();

	for (const t of capturas) {
		const chave = t.acquirerTransactionKey;
		if (!chave) continue;
		// Cancelamento ou chargeback: a venda inteira deixa de entrar no fluxo.
		if (numero(t.events?.cancellations) > 0 || numero(t.events?.chargebacks) > 0) canceladas.add(chave);
		if (numero(t.events?.captures) <= 0) continue;
		for (const p of t.installments ?? []) {
			const previstaEm = dataStone(p.previsionPaymentDate);
			if (!previstaEm) continue;
			const parcela = numero(p.installmentNumber) || 1;
			novas.set(`${chave}#${parcela}`, {
				stoneCode: m.stoneCode,
				loja: m.loja,
				chave,
				parcela,
				parcelas: numero(t.numberOfInstallments) || null,
				tipo: tipoCartaoStone(t.accountType),
				capturaEm: instanteStone(t.captureLocalDateTime),
				bruto: numero(p.grossAmount),
				liquido: numero(p.netAmount),
				previstaEm,
				pagaEm: null,
				pagamentoId: null,
				cancelada: false,
			});
		}
	}

	for (const t of pagas) {
		const chave = t.acquirerTransactionKey;
		if (!chave) continue;
		for (const p of t.installments ?? []) {
			const pagaEm = dataStone(p.paymentDate);
			if (!pagaEm) continue;
			const parcela = numero(p.installmentNumber) || 1;
			pagamentos.set(`${chave}#${parcela}`, {
				pagaEm,
				pagamentoId: p.paymentId != null ? String(p.paymentId) : null,
				// Se a venda é de antes do primeiro arquivo baixado, a parcela nasce aqui.
				base: {
					stoneCode: m.stoneCode,
					loja: m.loja,
					chave,
					parcela,
					parcelas: null,
					tipo: null,
					capturaEm: instanteStone(t.captureLocalDateTime),
					bruto: numero(p.grossAmount),
					liquido: numero(p.netAmount),
					previstaEm: dataStone(p.previsionPaymentDate) ?? pagaEm,
					pagaEm: null,
					pagamentoId: null,
					cancelada: false,
				},
			});
		}
	}

	const chaves = [
		...new Set([
			...[...novas.values()].map((n) => n.chave),
			...[...pagamentos.values()].map((p) => p.base.chave),
			...canceladas,
		]),
	];
	const existentes = chaves.length
		? await db.stone_parcelas.findMany({
				where: { stoneCode: m.stoneCode, chave: { in: chaves } },
				select: { id: true, chave: true, parcela: true },
			})
		: [];
	const idPorChave = new Map(existentes.map((e) => [`${e.chave}#${e.parcela}`, e.id]));

	const criar: NovaParcela[] = [];
	for (const [k, nova] of novas) if (!idPorChave.has(k)) criar.push(nova);
	for (const [k, pg] of pagamentos) {
		const id = idPorChave.get(k);
		if (id) {
			await db.stone_parcelas.update({
				where: { id },
				data: { pagaEm: pg.pagaEm, pagamentoId: pg.pagamentoId },
			});
			continue;
		}
		const pendente = criar.find((c) => `${c.chave}#${c.parcela}` === k);
		if (pendente) Object.assign(pendente, { pagaEm: pg.pagaEm, pagamentoId: pg.pagamentoId });
		else criar.push({ ...pg.base, pagaEm: pg.pagaEm, pagamentoId: pg.pagamentoId });
	}
	for (const c of criar) if (canceladas.has(c.chave)) c.cancelada = true;
	if (criar.length) await db.stone_parcelas.createMany({ data: criar });
	if (canceladas.size) {
		await db.stone_parcelas.updateMany({
			where: { stoneCode: m.stoneCode, chave: { in: [...canceladas] } },
			data: { cancelada: true },
		});
	}

	const depositos = (arquivo.payments ?? []).map((p) => ({
		id: p.id != null ? String(p.id) : null,
		valor: numero(p.totalAmount),
		banco: p.favoredBankAccount?.bankCode ?? null,
		agencia: p.favoredBankAccount?.bankBranch ?? null,
		conta: p.favoredBankAccount?.bankAccountNumber ?? null,
	}));
	const data = dataCivilISO(dia);
	const registro = {
		stoneCode: m.stoneCode,
		loja: m.loja,
		data,
		baixadoEm: new Date(),
		capturas: capturas.length,
		pagamentos: pagas.length,
		depositos,
		eventos: eventosDoArquivo(arquivo),
	};
	const anterior = await db.stone_arquivos.findFirst({ where: { stoneCode: m.stoneCode, data } });
	if (anterior) await db.stone_arquivos.update({ where: { id: anterior.id }, data: registro });
	else await db.stone_arquivos.create({ data: registro });
}

export type EventoStone = {
	id: string;
	/** Como a Stone chama: "Charge" (cobrança), … */
	descricao: string;
	tipo: number | null;
	/** Negativo = descontado do depósito; positivo = crédito. */
	valor: number;
	/** Dia em que a cobrança era devida (`YYYY-MM-DD`); difere quando faltou saldo. */
	originalEm: string | null;
};

/**
 * Os eventos que mexeram no depósito do dia. "CrossBalance" fica de fora: é só a
 * Stone passando o saldo de uma carteira para outra (sai de uma, entra na outra).
 */
function eventosDoArquivo(arquivo: ArquivoConciliacao): EventoStone[] {
	return (arquivo.financialEventAccounts ?? [])
		.filter((e) => e.description !== "CrossBalance" && e.eventId != null)
		.map((e) => {
			const original = dataStone(e.originalPaymentDate);
			return {
				id: String(e.eventId),
				descricao: e.description ?? "",
				tipo: e.type != null ? Number(e.type) : null,
				valor: numero(e.amount),
				originalEm: original ? dataCivilISO(original) : null,
			};
		});
}

/**
 * Baixa de novo o arquivo de um dia só para guardar os eventos (arquivos
 * baixados antes de existir o campo). Não mexe em parcelas nem depósitos.
 */
export async function completarEventosStone(stoneCode: string, dia: string): Promise<EventoStone[] | null> {
	const m = MAQUINAS_STONE.find((x) => x.stoneCode === stoneCode);
	const chave = m ? chaveDaMaquina(m) : null;
	const data = parseDataCivilISO(dia);
	if (!m || !chave || !data) return null;
	const r = await baixarArquivo(m, chave, data);
	if (!r.ok) return null;
	const eventos = eventosDoArquivo(r.arquivo);
	await db.stone_arquivos.updateMany({ where: { stoneCode, data: dia }, data: { eventos } });
	return eventos;
}

/** Dias que faltam baixar de uma máquina, em ordem, até o último disponível. */
async function diasPendentes(m: MaquinaStone): Promise<Date[]> {
	const ultimo = await db.stone_arquivos.findFirst({
		where: { stoneCode: m.stoneCode },
		orderBy: { data: "desc" },
		select: { data: true },
	});
	const ultimoBaixado = parseDataCivilISO(ultimo?.data);
	const inicio = ultimoBaixado
		? somarDiasCivil(ultimoBaixado, 1)
		: somarDiasCivil(obterHojeDataCivilUTC(), -DIAS_INICIAIS);
	const fim = ultimoDiaDisponivel();
	const dias: Date[] = [];
	for (let d = inicio; d <= fim; d = somarDiasCivil(d, 1)) dias.push(d);
	return dias;
}

export type StatusMaquinaStone = {
	stoneCode: string;
	loja: string;
	apelido: string;
	temChave: boolean;
	/** Último dia baixado, `YYYY-MM-DD`. */
	ultimoDia: string | null;
	pendentes: number;
};

export async function statusStone(): Promise<StatusMaquinaStone[]> {
	return Promise.all(
		MAQUINAS_STONE.map(async (m) => {
			const ultimo = await db.stone_arquivos.findFirst({
				where: { stoneCode: m.stoneCode },
				orderBy: { data: "desc" },
				select: { data: true },
			});
			const temChave = Boolean(chaveDaMaquina(m));
			return {
				stoneCode: m.stoneCode,
				loja: m.loja,
				apelido: m.apelido,
				temChave,
				ultimoDia: ultimo?.data ?? null,
				pendentes: temChave ? (await diasPendentes(m)).length : 0,
			};
		}),
	);
}

export type ResultadoSincronizacao = {
	baixados: number;
	restantes: number;
	erros: string[];
};

let emAndamento: Promise<ResultadoSincronizacao> | null = null;

/**
 * Baixa os arquivos que faltam, no máximo `limite` por chamada (a primeira
 * carga tem ~60 dias por máquina). Uma sincronização por vez no servidor.
 */
export function sincronizarStone(limite = 30): Promise<ResultadoSincronizacao> {
	emAndamento ??= executarSincronizacao(limite).finally(() => {
		emAndamento = null;
	});
	return emAndamento;
}

async function executarSincronizacao(limite: number): Promise<ResultadoSincronizacao> {
	const resultado: ResultadoSincronizacao = { baixados: 0, restantes: 0, erros: [] };
	for (const m of MAQUINAS_STONE) {
		const chave = chaveDaMaquina(m);
		if (!chave) continue;
		const dias = await diasPendentes(m);
		for (const [i, dia] of dias.entries()) {
			if (resultado.baixados >= limite) {
				resultado.restantes += dias.length - i;
				break;
			}
			const r = await baixarArquivo(m, chave, dia);
			if (!r.ok) {
				// Para nesta máquina para não deixar buraco; tenta de novo na próxima vez.
				resultado.erros.push(`${m.loja} ${dataCivilISO(dia)}: ${r.mensagem}`);
				resultado.restantes += dias.length - i;
				break;
			}
			await gravarArquivo(m, dia, r.arquivo);
			resultado.baixados += 1;
		}
	}
	return resultado;
}
