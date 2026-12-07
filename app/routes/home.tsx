import { useMemo, useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { getReceitas } from "~/models/receitas.server";
import type { Route } from "./+types/home";
import {
	calcularSaudeFinanceira,
	ehDespesaFixa,
	ehDespesaVariavel,
	ehRevenda,
	ehTransferenciaEntreLojas,
} from "~/utils/financeiro";
import { getCompras } from "~/models/compras.server";
import {
	getContasAPagar,
	getDespesas,
	getVencimentosDoDia,
} from "~/models/despesas.server";
import { useMesAnoContext } from "~/context/mes-ano-context";
import {
	isMesmoMesAnoDataCivilUTC,
	obterMesAnoAtual,
	obterMesAnoAnterior,
	obterMesAnoDaDataCivilUTC,
	obterHojeDataCivilUTC,
	formatarDiaVencimento,
	type MesAno,
} from "~/lib/mes-ano";
import { formatCurrencyBRL } from "~/lib/formatters";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import {
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
	type ChartConfig,
} from "~/components/ui/chart";
import { Badge } from "~/components/ui/badge";
import {
	BanknoteArrowDown,
	BanknoteArrowUp,
	Barcode,
	CalendarClock,
	CircleCheck,
	HandCoins,
	PiggyBank,
	ShoppingCart,
} from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import {
	CabecalhoPagina,
	FaixaIndicadores,
	formatPct,
	GradeKpis,
	Kpi,
	LinhaVariacao,
	MiniKpi,
	Pagina,
	variacao,
} from "~/components/pagina";
import { getEstoques } from "~/models/estoque";
import React from "react";
import { Link } from "react-router";

//grafico de area

export function meta({}: Route.MetaArgs) {
	return [
		{ title: "Resumo · BrasSaco Financeiro" },
	];
}
type ItemComDataValor = { data: Date | string | null; valor: number | null };
type ItemComPago = { pago?: boolean | null; conta?: string | null };

function toDate(value: Date | string | null) {
	if (!value) return null;
	return value instanceof Date ? value : new Date(value);
}

function filtrarPorMesAno<T extends ItemComDataValor>(
	itens: T[],
	mes: number,
	ano: number,
) {
	return itens.filter((item) =>
		isMesmoMesAnoDataCivilUTC(item.data, mes, ano),
	);
}

function somarValores(itens: ItemComDataValor[]) {
	return itens.reduce((total, item) => total + Number(item.valor || 0), 0);
}

type LancamentoEstoque = {
	data: Date | string | null;
	valor: number | null;
	local?: string | null;
};

/**
 * Estoque de ABERTURA do mês (o lançado no dia 1). Usa o total `todas`; nos
 * meses antigos que também têm uma linha por loja, as lojas ficam de fora para
 * não somar duas vezes. Sem `todas`, soma as lojas. Sem nada, `null`.
 */
function obterEstoqueAbertura(
	estoques: LancamentoEstoque[],
	{ mes, ano }: MesAno,
) {
	const doMes = estoques.filter((e) => isMesmoMesAnoDataCivilUTC(e.data, mes, ano));
	if (doMes.length === 0) return null;
	const total = doMes.filter((e) => e.local === "todas");
	return somarValores(total.length > 0 ? total : doMes);
}

function obterMesAnoSeguinte({ mes, ano }: MesAno): MesAno {
	return mes === 12 ? { mes: 1, ano: ano + 1 } : { mes: mes + 1, ano };
}


/**
 * Base de TODOS os números de despesa da home: só o que foi pago, e sem as
 * transferências entre lojas, que não são despesa (ver `ehTransferenciaEntreLojas`).
 *
 * A exclusão é feita aqui, na origem, e não em cada soma: assim o card de
 * despesa total, as fixas, as variáveis e o gráfico diário partem todos da
 * mesma base — não dá para uma delas esquecer o filtro.
 */
function filtrarDespesasPagas<T extends ItemComPago>(itens: T[]) {
	return itens.filter(
		(item) => item.pago === true && !ehTransferenciaEntreLojas(item.conta),
	);
}


function calcularLucroLiquido(
	faturamento: number,
	revendaPaga: number,
	variaveis: number,
	fixas: number,
) {
	const margemRS = faturamento - (revendaPaga + variaveis);
	return margemRS - fixas;
}

type DespesaClassificavel = ItemComDataValor & {
	tipo?: string | null;
	conta?: string | null;
};

/**
 * Separa as despesas pagas nas três parcelas do lucro.
 *
 * - `revenda`: conta Revenda em qualquer tipo — o custo da mercadoria na visão
 *   de caixa (lucro líquido), sem depender de como foi classificada.
 * - `variaveis`: variáveis SEM Revenda, porque a mercadoria já entra como custo
 *   à parte (Revenda paga no lucro líquido, CMV no lucro real). Tem que ser um
 *   filtro DENTRO das variáveis, nunca uma subtração do total de Revenda: já
 *   houve Revenda gravada como fixa, e subtraí-la de uma soma onde nunca entrou
 *   derrubava as variáveis abaixo de zero (jan/26 chegou a −R$ 7.106).
 * - `fixas`: "fixo" e "fixa" (ver `ehDespesaFixa`), também SEM Revenda: houve
 *   Revenda gravada como fixa (R$ 140 em out/26, R$ 230 em nov/26), que entrava
 *   na Revenda E nas fixas e saía duas vezes do lucro de caixa — e, no lucro
 *   real, saía como fixa por cima do CMV, que já conta a mercadoria.
 */
function classificarDespesas<T extends DespesaClassificavel>(despesas: T[]) {
	return {
		revenda: despesas.filter((d) => ehRevenda(d.conta)),
		variaveis: despesas.filter(
			(d) => ehDespesaVariavel(d.tipo) && !ehRevenda(d.conta),
		),
		fixas: despesas.filter((d) => ehDespesaFixa(d.tipo) && !ehRevenda(d.conta)),
	};
}

function diasNoMes({ mes, ano }: MesAno) {
	return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

/**
 * Totais e KPIs de UM mês — a mesma conta para o mês selecionado, o anterior
 * e cada ponto da tendência, para os três nunca divergirem.
 */
function resumirMes<D extends DespesaClassificavel>(
	fontes: {
		receitas: ItemComDataValor[];
		compras: ItemComDataValor[];
		despesasPagas: D[];
		estoques: LancamentoEstoque[];
	},
	mesAno: MesAno,
) {
	const { mes, ano } = mesAno;
	const receitas = filtrarPorMesAno(fontes.receitas, mes, ano);
	const compras = filtrarPorMesAno(fontes.compras, mes, ano);
	const despesas = filtrarPorMesAno(fontes.despesasPagas, mes, ano);
	const { revenda, variaveis, fixas } = classificarDespesas(despesas);

	const totais = {
		receitas: somarValores(receitas),
		compras: somarValores(compras),
		despesas: somarValores(despesas),
		revenda: somarValores(revenda),
		variaveis: somarValores(variaveis),
		fixas: somarValores(fixas),
	};
	// Estoque do dia 1 = abertura do mês; o final é a abertura do mês seguinte.
	const estoqueInicial = obterEstoqueAbertura(fontes.estoques, mesAno);
	const estoqueFinal = obterEstoqueAbertura(
		fontes.estoques,
		obterMesAnoSeguinte(mesAno),
	);
	const saude = calcularSaudeFinanceira({
		faturamento: totais.receitas,
		revendaPaga: totais.revenda,
		compras: totais.compras,
		variaveis: totais.variaveis,
		fixas: totais.fixas,
		estoqueInicial,
		estoqueFinal,
		diasNoPeriodo: diasNoMes(mesAno),
	});

	return {
		mesAno,
		listas: { receitas, compras, despesas, revenda, variaveis, fixas },
		totais,
		estoqueInicial,
		saude,
	};
}

/** Os 12 meses terminando em `fim` (inclusive), do mais antigo ao mais novo. */
function ultimos12Meses(fim: MesAno) {
	const meses: MesAno[] = [fim];
	while (meses.length < 12) meses.unshift(obterMesAnoAnterior(meses[0]));
	return meses;
}

/** De que mês vem o número que depende de CMV, quando não é o selecionado. */
function descreverMesCmv(mesCmv: MesAno, selecionado: MesAno) {
	return mesCmv.mes === selecionado.mes && mesCmv.ano === selecionado.ano
		? "mês fechado"
		: `último mês fechado: ${formatarMesCurto(mesCmv)}`;
}

function formatarMesCurto({ mes, ano }: MesAno) {
	const nome = new Date(Date.UTC(ano, mes - 1, 1)).toLocaleDateString("pt-BR", {
		month: "short",
		timeZone: "UTC",
	});
	return `${nome.replace(".", "")}/${String(ano).slice(2)}`;
}

function formatarChaveData(value: Date | string | null) {
	const date = toDate(value);
	if (!date) return null;
	return date.toISOString().slice(0, 10);
}

/** Rótulo pt-BR para chave `YYYY-MM-DD` sem deslocar o dia (calendário = UTC civil). */
function formatarLabelDiaISO(chave: string) {
	const [y, m, d] = chave.split("-").map(Number);
	if (!y || !m || !d) return chave;
	return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("pt-BR", {
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
}

function criarMapaDiario(itens: ItemComDataValor[]) {
	const mapa = new Map<string, number>();
	itens.forEach((item) => {
		const chave = formatarChaveData(item.data);
		if (!chave) return;
		const atual = mapa.get(chave) ?? 0;
		mapa.set(chave, atual + Number(item.valor || 0));
	});
	return mapa;
}

function criarDiasMes(mes: number, ano: number) {
	const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
	const dias: string[] = [];
	const mesStr = String(mes).padStart(2, "0");
	for (let dia = 1; dia <= ultimoDia; dia += 1) {
		dias.push(`${ano}-${mesStr}-${String(dia).padStart(2, "0")}`);
	}
	return dias;
}

type ChartMode = "diario" | "acumulado";

function criarSerieChart(
	dias: string[],
	receitasMap: Map<string, number>,
	despesasMap: Map<string, number>,
	comprasMap: Map<string, number>,
	revendaMap: Map<string, number>,
	variaveisMap: Map<string, number>,
	fixasMap: Map<string, number>,
	lucroRealMensal: number | null,
	modo: ChartMode,
) {
	let receitasAcumuladas = 0;
	let despesasAcumuladas = 0;
	let comprasAcumuladas = 0;
	let lucroLiquidoAcumulado = 0;

	return dias.map((dia) => {
		const receitasDia = receitasMap.get(dia) ?? 0;
		const despesasDia = despesasMap.get(dia) ?? 0;
		const comprasDia = comprasMap.get(dia) ?? 0;
		const variaveisDia = variaveisMap.get(dia) ?? 0;
		const fixasDia = fixasMap.get(dia) ?? 0;
		// Mesma base do card: Revenda paga + variáveis sem Revenda + fixas
		const lucroLiquidoDia = calcularLucroLiquido(
			receitasDia,
			revendaMap.get(dia) ?? 0,
			variaveisDia,
			fixasDia,
		);

		if (modo === "acumulado") {
			receitasAcumuladas += receitasDia;
			despesasAcumuladas += despesasDia;
			comprasAcumuladas += comprasDia;
			lucroLiquidoAcumulado += lucroLiquidoDia;

			return {
				date: dia,
				receitas: receitasAcumuladas,
				despesas: despesasAcumuladas,
				compras: comprasAcumuladas,
				lucroLiquido: lucroLiquidoAcumulado,
				lucroReal: lucroRealMensal,
			};
		}

		return {
			date: dia,
			receitas: receitasDia,
			despesas: despesasDia,
			compras: comprasDia,
			lucroLiquido: lucroLiquidoDia,
			lucroReal: lucroRealMensal,
		};
	});
}

function criarOpcoesMesAno(
	receitas: ItemComDataValor[],
	compras: ItemComDataValor[],
	despesas: ItemComDataValor[],
	selecionado: MesAno,
) {
	const chaves = new Set<string>();
	const incluirData = (data: Date | string | null) => {
		const m = obterMesAnoDaDataCivilUTC(data);
		if (!m) return;
		chaves.add(`${m.mes}-${m.ano}`);
	};

	receitas.forEach((r) => incluirData(r.data));
	compras.forEach((c) => incluirData(c.data));
	despesas.forEach((d) => incluirData(d.data));
	chaves.add(`${selecionado.mes}-${selecionado.ano}`);

	return [...chaves]
		.map((chave) => {
			const [mesStr, anoStr] = chave.split("-");
			const mes = Number(mesStr);
			const ano = Number(anoStr);
			return { mes, ano };
		})
		.sort((a, b) => {
			if (a.ano !== b.ano) return b.ano - a.ano;
			return b.mes - a.mes;
		});
}

export async function loader() {
	const receitas = await getReceitas();
	const compras = await getCompras();
	const despesas = await getDespesas();
	const despesasPagas = filtrarDespesasPagas(despesas);
	const mesAno = obterMesAnoAtual();
	const estoques = await getEstoques();
	const opcoesMesAno = criarOpcoesMesAno(
		receitas,
		compras,
		despesasPagas,
		mesAno,
	);

	return {
		receitas,
		compras,
		despesasPagas,
		mesAno,
		opcoesMesAno,
		estoques,
		contasAPagar: resumirContasAPagar(await getContasAPagar()),
		vencimentos: await getVencimentosDoDia(),
	};
}

function urlBoleto(id: string, boleto: string) {
	return boleto.startsWith("http://") || boleto.startsWith("https://")
		? boleto
		: `/despesas/boleto/${id}`;
}

/**
 * Posição de HOJE dos boletos em aberto (não depende do mês selecionado):
 * o que já venceu e o que vence nos próximos 7 dias. É o que ainda vai sair
 * do lucro de caixa quando for pago.
 */
function resumirContasAPagar(abertas: ItemComDataValor[]) {
	const hoje = obterHojeDataCivilUTC().getTime();
	const daquiA7Dias = hoje + 7 * 24 * 60 * 60 * 1000;
	const resumo = { total: 0, quantidade: 0, vencido: 0, quantidadeVencida: 0, proximos7Dias: 0 };
	for (const conta of abertas) {
		const valor = Number(conta.valor || 0);
		const data = toDate(conta.data)?.getTime();
		resumo.total += valor;
		resumo.quantidade += 1;
		if (data == null) continue;
		if (data < hoje) {
			resumo.vencido += valor;
			resumo.quantidadeVencida += 1;
		} else if (data < daquiA7Dias) {
			resumo.proximos7Dias += valor;
		}
	}
	return resumo;
}
const NOMES_MES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** Valor curto para o eixo dos gráficos: 12 mil, 1,2 mi. */
function formatarBRLCurto(v: number) {
	const a = Math.abs(v);
	if (a >= 1_000_000) return `${(v / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
	if (a >= 1_000) return `${Math.round(v / 1_000).toLocaleString("pt-BR")} mil`;
	return String(Math.round(v));
}

const chartConfig = {
	receitas: { label: "Receitas", theme: { light: "#1d4ed8", dark: "#3b82f6" } },
	despesas: { label: "Despesas", theme: { light: "#dc2626", dark: "#ef4444" } },
	compras: { label: "Compras", theme: { light: "#059669", dark: "#10b981" } },
	lucroLiquido: { label: "Lucro líquido", theme: { light: "#d97706", dark: "#f59e0b" } },
	lucroReal: { label: "Lucro real", theme: { light: "#7c3aed", dark: "#a78bfa" } },
} satisfies ChartConfig;

/** Linha do tooltip: a cor e o nome da série, e o valor em R$. */
const linhaDoTooltip = (value: unknown, name: unknown, item: { color?: string }) => (
	<div className='flex w-full items-center justify-between gap-4'>
		<span className='flex items-center gap-1.5 text-muted-foreground'>
			<span className='size-2 rounded-[2px]' style={{ background: item.color }} />
			{chartConfig[name as keyof typeof chartConfig]?.label ?? String(name)}
		</span>
		<span className='font-mono font-medium tabular-nums'>{formatCurrencyBRL(Number(value))}</span>
	</div>
);

export default function Home({ loaderData }: Route.ComponentProps) {
	const {
		receitas,
		compras,
		despesasPagas,
		mesAno,
		estoques,
		contasAPagar,
		vencimentos,
	} = loaderData;
	const mesAnoContext = useMesAnoContext();
	const mesAnoSelecionado = mesAnoContext?.mesAno ?? mesAno;
	const [chartMode, setChartMode] = useState<ChartMode>("acumulado");

	/** Os 12 meses até o selecionado; o último é o próprio mês selecionado. */
	const tendencia = useMemo(
		() =>
			ultimos12Meses(mesAnoSelecionado).map((m) =>
				resumirMes({ receitas, compras, despesasPagas, estoques }, m),
			),
		[receitas, compras, despesasPagas, estoques, mesAnoSelecionado.mes, mesAnoSelecionado.ano],
	);
	const atual = tendencia[tendencia.length - 1];
	const anterior = tendencia[tendencia.length - 2];
	const { totais, saude: saudeFinanceira, estoqueInicial } = atual;
	/**
	 * Margem bruta e cobertura precisam de CMV. No mês em andamento ele ainda não
	 * existe, então os cards mostram o último mês fechado — e dizem qual é.
	 */
	const ultimoMesComCmv = useMemo(
		() => [...tendencia].reverse().find((r) => r.saude.cmv != null) ?? null,
		[tendencia],
	);

	// Mês em andamento: comparar o parcial com o mês cheio anterior engana, e o
	// mini-gráfico para no último mês fechado.
	const hoje = obterMesAnoAtual();
	const mesCorrente = hoje.mes === mesAnoSelecionado.mes && hoje.ano === mesAnoSelecionado.ano;
	const diaDeHoje = obterHojeDataCivilUTC().getUTCDate();
	const historico = mesCorrente ? tendencia.slice(0, -1) : tendencia;
	// "nov/26": o mês de cada ponto dos mini-gráficos, mostrado ao passar o mouse.
	const rotulosHistorico = historico.map((m) => `${NOMES_MES[m.mesAno.mes - 1].slice(0, 3).toLowerCase()}/${String(m.mesAno.ano).slice(2)}`);
	const nomeMes = NOMES_MES[mesAnoSelecionado.mes - 1];
	const nomeMesAnterior = NOMES_MES[anterior.mesAno.mes - 1].slice(0, 3);
	const parcial = <span>parcial · dia {diaDeHoje} de {diasNoMes(mesAnoSelecionado)}</span>;

	const chartData = useMemo(() => {
		const { listas } = atual;
		return criarSerieChart(
			criarDiasMes(mesAnoSelecionado.mes, mesAnoSelecionado.ano),
			criarMapaDiario(listas.receitas),
			criarMapaDiario(listas.despesas),
			criarMapaDiario(listas.compras),
			criarMapaDiario(listas.revenda),
			criarMapaDiario(listas.variaveis),
			criarMapaDiario(listas.fixas),
			atual.saude.lucroLiquidoReal,
			chartMode,
		);
		// Mês em andamento: os dias que ainda não chegaram ficam fora (no acumulado
		// viravam uma reta até o fim do mês).
	}, [atual, chartMode]);
	const chartDataAteHoje = mesCorrente ? chartData.slice(0, diaDeHoje) : chartData;

	const tendenciaData = useMemo(
		() =>
			tendencia.map((r) => ({
				mes: formatarMesCurto(r.mesAno),
				receitas: r.totais.receitas,
				lucroLiquido: r.saude.lucroLiquido,
				lucroReal: r.saude.lucroLiquidoReal,
			})),
		[tendencia],
	);

	/** Para onde foi o dinheiro: despesas pagas do mês por conta. */
	const composicao = useMemo(() => {
		const porConta = new Map<string, number>();
		for (const d of atual.listas.despesas as Array<ItemComDataValor & { conta?: string | null }>) {
			const conta = d.conta?.trim() || "Sem conta";
			porConta.set(conta, (porConta.get(conta) ?? 0) + Number(d.valor || 0));
		}
		const total = [...porConta.values()].reduce((s, v) => s + v, 0);
		const ordenadas = [...porConta].map(([conta, valor]) => ({ conta, valor })).sort((a, b) => b.valor - a.valor);
		const resto = ordenadas.slice(7).reduce((s, x) => s + x.valor, 0);
		const linhas = resto > 0 ? [...ordenadas.slice(0, 7), { conta: "Outras", valor: resto }] : ordenadas;
		return { total, linhas: linhas.map((l) => ({ ...l, pct: total > 0 ? (l.valor / total) * 100 : 0 })) };
	}, [atual]);

	const lucro = saudeFinanceira.lucroLiquido;

	return (
		<Pagina>
			<CabecalhoPagina
				titulo='Resumo'
				descricao={`Resultado de ${nomeMes} de ${mesAnoSelecionado.ano}${mesCorrente ? " · mês em andamento" : ""}`}>
				{vencimentos.itens.length === 0 ? (
					<Badge variant='outline' className='gap-1.5 bg-background'>
						<CircleCheck className='size-3.5 text-emerald-600' />
						Nada vencendo {vencimentos.de === vencimentos.ate ? "hoje" : "no fim de semana"}
					</Badge>
				) : null}
			</CabecalhoPagina>

			{vencimentos.itens.length > 0 ? <VencimentosCard vencimentos={vencimentos} /> : null}

			<GradeKpis>
				<Kpi
					titulo='Receitas'
					icone={BanknoteArrowUp}
					tom='azul'
					valor={formatCurrencyBRL(totais.receitas)}
					linha={mesCorrente ? parcial : <LinhaVariacao pct={variacao(totais.receitas, anterior.totais.receitas)} contra={nomeMesAnterior} />}
					historico={historico.map((m) => m.totais.receitas)}
					historicoRotulos={rotulosHistorico}
				/>
				<Kpi
					titulo='Despesas pagas'
					icone={BanknoteArrowDown}
					tom='vermelho'
					valor={formatCurrencyBRL(totais.despesas)}
					linha={
						mesCorrente ? parcial : (
							<LinhaVariacao pct={variacao(totais.despesas, anterior.totais.despesas)} contra={nomeMesAnterior} bomQuandoSobe={false} />
						)
					}
					historico={historico.map((m) => m.totais.despesas)}
					historicoRotulos={rotulosHistorico}
				/>
				<Kpi
					titulo='Compras (NF)'
					icone={ShoppingCart}
					tom='verde'
					valor={formatCurrencyBRL(totais.compras)}
					linha={
						mesCorrente ? parcial : (
							<LinhaVariacao pct={variacao(totais.compras, anterior.totais.compras)} contra={nomeMesAnterior} bomQuandoSobe={false} />
						)
					}
					historico={historico.map((m) => m.totais.compras)}
					historicoRotulos={rotulosHistorico}
				/>
				<Kpi
					titulo='Lucro líquido'
					icone={PiggyBank}
					tom={lucro >= 0 ? "ambar" : "vermelho"}
					valor={formatCurrencyBRL(lucro)}
					valorClasse={lucro < 0 ? "text-red-600" : ""}
					linha={
						<>
							{mesCorrente ? null : <LinhaVariacao pct={variacao(lucro, anterior.saude.lucroLiquido)} contra={nomeMesAnterior} />}
							<span>
								{mesCorrente ? "" : "· "}lucratividade {formatPct(saudeFinanceira.lucratividade)}
							</span>
						</>
					}
					historico={historico.map((m) => m.saude.lucroLiquido)}
					historicoRotulos={rotulosHistorico}
				/>
			</GradeKpis>

			<FaixaIndicadores>
				<MiniKpi
					titulo='Lucro real (CMV)'
					valor={saudeFinanceira.lucroLiquidoReal != null ? formatCurrencyBRL(saudeFinanceira.lucroLiquidoReal) : "aguardando"}
					valorClasse={
						saudeFinanceira.lucroLiquidoReal == null
							? "text-muted-foreground"
							: saudeFinanceira.lucroLiquidoReal < 0
								? "text-red-600"
								: ""
					}
					nota={
						saudeFinanceira.lucratividadeReal != null
							? `${formatPct(saudeFinanceira.lucratividadeReal)} · CMV ${formatCurrencyBRL(saudeFinanceira.cmv ?? 0)}`
							: estoqueInicial == null
								? "sem estoque de abertura do mês"
								: "falta o estoque do dia 1 do mês seguinte"
					}
				/>
				<MiniKpi
					titulo='Ponto de equilíbrio'
					valor={formatCurrencyBRL(saudeFinanceira.pontoEquilibrio)}
					nota={`margem ${formatPct(saudeFinanceira.margemEquilibrio)} · ${saudeFinanceira.baseEquilibrio === "cmv" ? "base CMV" : "base caixa"}`}
				/>
				<MiniKpi
					titulo='Margem bruta'
					valor={ultimoMesComCmv?.saude.margemBruta != null ? formatPct(ultimoMesComCmv.saude.margemBruta) : "—"}
					nota={
						ultimoMesComCmv
							? `markup ${ultimoMesComCmv.saude.markup != null ? `${ultimoMesComCmv.saude.markup.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}×` : "—"} · ${descreverMesCmv(ultimoMesComCmv.mesAno, mesAnoSelecionado)}`
							: "sem estoque para o CMV"
					}
				/>
				<MiniKpi
					titulo='Cobertura de estoque'
					valor={
						ultimoMesComCmv?.saude.coberturaEstoqueDias != null
							? `${Math.round(ultimoMesComCmv.saude.coberturaEstoqueDias)} dias`
							: "—"
					}
					nota={ultimoMesComCmv ? descreverMesCmv(ultimoMesComCmv.mesAno, mesAnoSelecionado) : "sem estoque para o CMV"}
				/>
			</FaixaIndicadores>

			<div className='grid grid-cols-1 gap-4 lg:grid-cols-3'>
				<Card className='shadow-xs lg:col-span-2'>
					<CardHeader>
						<CardTitle>Movimento de {nomeMes}</CardTitle>
						<CardDescription>
							{chartMode === "acumulado" ? "Acumulado dia a dia" : "Valor de cada dia"}
						</CardDescription>
						<CardAction>
							<Alternador
								valor={chartMode}
								opcoes={[
									{ valor: "diario", rotulo: "Diário" },
									{ valor: "acumulado", rotulo: "Acumulado" },
								]}
								onChange={setChartMode}
							/>
						</CardAction>
					</CardHeader>
					<CardContent className='px-2 sm:px-6'>
						<ChartContainer config={chartConfig} className='aspect-auto h-[280px] w-full'>
							<ComposedChart data={chartDataAteHoje} margin={{ left: 4, right: 12 }}>
								<defs>
									<linearGradient id='fillReceitas' x1='0' y1='0' x2='0' y2='1'>
										<stop offset='5%' stopColor='var(--color-receitas)' stopOpacity={0.35} />
										<stop offset='95%' stopColor='var(--color-receitas)' stopOpacity={0.02} />
									</linearGradient>
									<linearGradient id='fillDespesas' x1='0' y1='0' x2='0' y2='1'>
										<stop offset='5%' stopColor='var(--color-despesas)' stopOpacity={0.3} />
										<stop offset='95%' stopColor='var(--color-despesas)' stopOpacity={0.02} />
									</linearGradient>
								</defs>
								<CartesianGrid vertical={false} />
								<XAxis
									dataKey='date'
									tickLine={false}
									axisLine={false}
									tickMargin={8}
									minTickGap={32}
									tickFormatter={(value) => formatarLabelDiaISO(String(value))}
								/>
								<YAxis tickLine={false} axisLine={false} width={68} tickFormatter={(v) => formatarBRLCurto(Number(v))} />
								<ChartTooltip
									cursor={false}
									content={
										<ChartTooltipContent
											indicator='dot'
											labelFormatter={(_, p) => formatarLabelDiaISO(String(p?.[0]?.payload?.date ?? ""))}
											formatter={linhaDoTooltip}
										/>
									}
								/>
								<Area dataKey='receitas' type='monotone' fill='url(#fillReceitas)' stroke='var(--color-receitas)' strokeWidth={2} />
								<Area dataKey='despesas' type='monotone' fill='url(#fillDespesas)' stroke='var(--color-despesas)' strokeWidth={2} />
								<Line dataKey='compras' type='monotone' stroke='var(--color-compras)' strokeWidth={2} dot={false} />
								<Line dataKey='lucroLiquido' type='monotone' stroke='var(--color-lucroLiquido)' strokeWidth={2} strokeDasharray='4 3' dot={false} />
								<ChartLegend content={<ChartLegendContent />} />
							</ComposedChart>
						</ChartContainer>
					</CardContent>
				</Card>

				<ContasAPagarCard contas={contasAPagar} />
			</div>

			<div className='grid grid-cols-1 gap-4 lg:grid-cols-3'>
				<Card className='shadow-xs lg:col-span-2'>
					<CardHeader>
						<CardTitle>Últimos 12 meses</CardTitle>
						<CardDescription>
							Receitas, lucro de caixa e lucro real (só nos meses com estoque de fechamento)
						</CardDescription>
					</CardHeader>
					<CardContent className='px-2 sm:px-6'>
						<ChartContainer config={chartConfig} className='aspect-auto h-[280px] w-full'>
							<ComposedChart data={tendenciaData} margin={{ left: 4, right: 12 }}>
								<CartesianGrid vertical={false} />
								<XAxis dataKey='mes' tickLine={false} axisLine={false} tickMargin={8} />
								<YAxis tickLine={false} axisLine={false} width={68} tickFormatter={(v) => formatarBRLCurto(Number(v))} />
								<ChartTooltip cursor={{ fill: "var(--muted)", opacity: 0.5 }} content={<ChartTooltipContent indicator='dot' formatter={linhaDoTooltip} />} />
								<Bar dataKey='receitas' fill='var(--color-receitas)' radius={[4, 4, 0, 0]} maxBarSize={36} fillOpacity={0.85} />
								<Line dataKey='lucroLiquido' type='monotone' stroke='var(--color-lucroLiquido)' strokeWidth={2} dot={{ r: 3 }} />
								<Line dataKey='lucroReal' type='monotone' stroke='var(--color-lucroReal)' strokeWidth={2} dot={{ r: 3 }} connectNulls={false} />
								<ChartLegend content={<ChartLegendContent />} />
							</ComposedChart>
						</ChartContainer>
					</CardContent>
				</Card>

				<Card className='shadow-xs'>
					<CardHeader>
						<CardTitle>Para onde foi o dinheiro</CardTitle>
						<CardDescription>Despesas pagas em {nomeMes}, por conta</CardDescription>
						<CardAction>
							<Badge variant='outline' className='tabular-nums'>{formatCurrencyBRL(composicao.total)}</Badge>
						</CardAction>
					</CardHeader>
					<CardContent>
						{composicao.linhas.length ? (
							<ul className='flex flex-col gap-3'>
								{composicao.linhas.map((l) => (
									<li key={l.conta}>
										<div className='mb-1 flex items-baseline justify-between gap-3 text-sm'>
											<span className='truncate font-medium'>{l.conta}</span>
											<span className='shrink-0 tabular-nums text-muted-foreground'>
												<span className='font-medium text-foreground'>{formatCurrencyBRL(l.valor)}</span> ·{" "}
												{formatPct(l.pct, 0)}
											</span>
										</div>
										<div className='h-2 overflow-hidden rounded-full bg-muted'>
											<div
												className='h-full rounded-full bg-red-600/80 dark:bg-red-500/80'
												style={{ width: `${Math.max(l.pct, 1)}%` }}
											/>
										</div>
									</li>
								))}
							</ul>
						) : (
							<p className='py-8 text-center text-sm text-muted-foreground'>Nenhuma despesa paga no mês</p>
						)}
					</CardContent>
				</Card>
			</div>
		</Pagina>
	);
}

/** Botões encostados para escolher uma visão (diário/acumulado…). */
function Alternador<T extends string>({
	valor,
	opcoes,
	onChange,
}: {
	valor: T;
	opcoes: { valor: T; rotulo: string }[];
	onChange: (v: T) => void;
}) {
	return (
		<div className='inline-flex rounded-md border bg-background p-0.5'>
			{opcoes.map((o) => (
				<button
					key={o.valor}
					type='button'
					onClick={() => onChange(o.valor)}
					className={`rounded-sm px-2.5 py-1 text-sm transition-colors ${
						valor === o.valor ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:text-foreground"
					}`}>
					{o.rotulo}
				</button>
			))}
		</div>
	);
}

/** Boletos em aberto hoje: o total, o que venceu e o que vence na semana. */
function ContasAPagarCard({ contas }: { contas: Route.ComponentProps["loaderData"]["contasAPagar"] }) {
	const aVencer = contas.total - contas.vencido - contas.proximos7Dias;
	const partes = [
		{ rotulo: "Vencido", valor: contas.vencido, cor: "bg-red-600" },
		{ rotulo: "Próximos 7 dias", valor: contas.proximos7Dias, cor: "bg-amber-500" },
		{ rotulo: "Depois", valor: Math.max(aVencer, 0), cor: "bg-blue-600" },
	];
	return (
		<Card className='shadow-xs'>
			<CardHeader>
				<CardTitle>Contas a pagar</CardTitle>
				<CardDescription>
					{contas.quantidade} {contas.quantidade === 1 ? "boleto" : "boletos"} em aberto hoje
				</CardDescription>
				<CardAction>
					<span className='grid size-8 place-items-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400'>
						<HandCoins className='size-4' />
					</span>
				</CardAction>
			</CardHeader>
			<CardContent className='flex flex-1 flex-col gap-4'>
				<p className='text-3xl font-semibold tracking-tight tabular-nums'>{formatCurrencyBRL(contas.total)}</p>
				{contas.total > 0 ? (
					<div className='flex h-2 overflow-hidden rounded-full bg-muted'>
						{partes.map((p) =>
							p.valor > 0 ? <div key={p.rotulo} className={p.cor} style={{ width: `${(p.valor / contas.total) * 100}%` }} /> : null,
						)}
					</div>
				) : null}
				<ul className='flex flex-col gap-2 text-sm'>
					{partes.map((p) => (
						<li key={p.rotulo} className='flex items-center justify-between gap-3'>
							<span className='flex items-center gap-2 text-muted-foreground'>
								<span className={`size-2 rounded-full ${p.cor}`} />
								{p.rotulo}
								{p.rotulo === "Vencido" && contas.quantidadeVencida > 0 ? (
									<Badge variant='destructive' className='h-5 px-1.5 text-[10px]'>
										{contas.quantidadeVencida}
									</Badge>
								) : null}
							</span>
							<span className='font-medium tabular-nums'>{formatCurrencyBRL(p.valor)}</span>
						</li>
					))}
				</ul>
			</CardContent>
			<CardFooter className='text-sm'>
				<Link to='/contas_a_pagar' className='text-muted-foreground underline-offset-4 hover:underline'>
					Abrir contas a pagar
				</Link>
			</CardFooter>
		</Card>
	);
}

function VencimentosCard({
	vencimentos,
}: {
	vencimentos: Route.ComponentProps["loaderData"]["vencimentos"];
}) {
	const { de, ate, itens, total } = vencimentos;
	const periodo =
		de === ate
			? "hoje"
			: `de ${formatarDiaVencimento(de)} a ${formatarDiaVencimento(ate)}`;
	const linkLista = `/contas_a_pagar?de=${de}&ate=${ate}`;

	return (
		<Card className='border-amber-300/70 shadow-xs dark:border-amber-900/60'>
			<CardHeader>
				<CardTitle className='flex items-center gap-2'>
					<span className='grid size-7 place-items-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400'>
						<CalendarClock className='size-4' />
					</span>
					Vencimentos {periodo}
				</CardTitle>
				<CardDescription>
					{itens.length} {itens.length === 1 ? "título" : "títulos"} a pagar
				</CardDescription>
				<CardAction>
					<Badge variant='outline' className='text-sm font-semibold tabular-nums'>
						{formatCurrencyBRL(total)}
					</Badge>
				</CardAction>
			</CardHeader>
			<CardContent>
				<div className='overflow-hidden rounded-lg border'>
					<Table>
						<TableHeader className='bg-muted'>
							<TableRow>
								{de !== ate ? <TableHead className='w-20'>Dia</TableHead> : null}
								<TableHead>Fornecedor</TableHead>
								<TableHead>Loja</TableHead>
								<TableHead className='text-right'>Valor</TableHead>
								<TableHead className='w-10' />
							</TableRow>
						</TableHeader>
						<TableBody>
							{itens.map((item) => (
								<TableRow key={item.id}>
									{de !== ate ? (
										<TableCell className='text-muted-foreground'>
											{item.data ? formatarDiaVencimento(item.data) : "—"}
										</TableCell>
									) : null}
									<TableCell className='max-w-[320px] truncate'>
										<span className='font-medium'>{item.fornecedor || item.descricao || "—"}</span>
										{item.fornecedor && item.descricao ? (
											<span className='text-muted-foreground'> · {item.descricao}</span>
										) : null}
									</TableCell>
									<TableCell>
										{item.loja ? (
											<Badge variant='outline' className='px-1.5 text-muted-foreground'>
												{item.loja}
											</Badge>
										) : null}
									</TableCell>
									<TableCell className='text-right tabular-nums'>{formatCurrencyBRL(item.valor)}</TableCell>
									<TableCell>
										{item.boleto ? (
											<a
												href={urlBoleto(item.id, item.boleto)}
												target='_blank'
												rel='noopener noreferrer'
												title='Ver boleto'
												className='inline-flex rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground'>
												<Barcode className='size-4' />
											</a>
										) : null}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			</CardContent>
			<CardFooter className='text-sm'>
				<Link to={linkLista} className='text-muted-foreground underline-offset-4 hover:underline'>
					Ver na lista de contas a pagar
				</Link>
			</CardFooter>
		</Card>
	);
}
