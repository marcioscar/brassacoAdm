import { Fragment, useEffect, useMemo, useState } from "react";
import { useFetcher, useRevalidator, useSearchParams } from "react-router";
import { ChevronDown, ChevronRight, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { Route } from "./+types/fluxo_caixa";
import { obterHojeDataCivilUTC, somarDiasCivil } from "~/lib/mes-ano";
import { formatCurrencyBRL } from "~/lib/formatters";
import {
	montarFluxoCaixa,
	movimentoRealizado,
	type ItemFluxo,
	type OrigemFluxo,
} from "~/models/fluxo-caixa.server";
import { INICIO_FLUXO } from "~/lib/fluxo";
import { parseDataCivilISO } from "~/lib/mes-ano";
import { sincronizarStone, statusStone, type ResultadoSincronizacao } from "~/models/stone.server";
import { getSaldos, salvarSaldos, type Saldo } from "~/models/saldos.server";
import { Input } from "~/components/ui/input";
import { Card, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import { Badge } from "~/components/ui/badge";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";

export function meta({}: Route.MetaArgs) {
	return [{ title: "Fluxo de caixa" }, { name: "description", content: "Fluxo de caixa previsto" }];
}

const OPCOES_DIAS = [7, 15, 30, 60, 90];
const LOJAS = ["QI", "QNE", "NRT", "SDS"];
/** Até quantos arquivos da Stone o carregamento da página baixa sozinho (o dia a dia é 3). */
const AUTO_SINCRONIZAR_ATE = 9;

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url);
	const diasParam = Number(url.searchParams.get("dias"));
	const dias = OPCOES_DIAS.includes(diasParam) ? diasParam : 30;
	const lojaParam = url.searchParams.get("loja") ?? "";
	const loja = LOJAS.includes(lojaParam) ? lojaParam : "todas";

	let status = await statusStone();
	let sincronizacao: ResultadoSincronizacao | null = null;
	const pendentes = status.reduce((s, m) => s + m.pendentes, 0);
	if (pendentes > 0 && pendentes <= AUTO_SINCRONIZAR_ATE) {
		sincronizacao = await sincronizarStone(AUTO_SINCRONIZAR_ATE);
		status = await statusStone();
	}

	const hoje = obterHojeDataCivilUTC();
	const fluxo = await montarFluxoCaixa(hoje, somarDiasCivil(hoje, dias - 1), status);
	const daLoja = (i: ItemFluxo) => loja === "todas" || i.loja === loja;
	const saldos = await getSaldos();
	// Saldo informado (ex.: 01/12) + o que entrou e saiu desde então = saldo de hoje.
	const dataSaldo = saldos.map((s) => s.data).sort()[0];
	const realizado = dataSaldo
		? await movimentoRealizado(parseDataCivilISO(dataSaldo) ?? hoje, hoje)
		: { recebido: 0, pago: 0 };
	return {
		dias,
		loja,
		saldos,
		realizado,
		status,
		sincronizacao,
		fluxo: { ...fluxo, itens: fluxo.itens.filter(daLoja), atrasados: fluxo.atrasados.filter(daLoja) },
	};
}

export async function action({ request }: Route.ActionArgs) {
	const formData = await request.formData();
	if (formData.get("intent") === "saldos") {
		const lista = JSON.parse(String(formData.get("saldos") ?? "[]")) as Saldo[];
		await salvarSaldos(lista);
		return { sincronizacao: null };
	}
	if (formData.get("intent") === "sincronizar") {
		return { sincronizacao: await sincronizarStone(45) };
	}
	return { sincronizacao: null };
}

type Coluna = "stone" | "estimado" | "inter" | "saidas";

function colunaDe(origem: OrigemFluxo): Coluna {
	if (origem === "stone") return "stone";
	if (origem === "cartao_estimado") return "estimado";
	if (origem === "inter_cobranca" || origem === "inter_boleto") return "inter";
	return "saidas";
}

const ROTULO_ORIGEM: Record<OrigemFluxo, string> = {
	stone: "Stone",
	cartao_estimado: "Cartão estimado",
	inter_cobranca: "Inter · venda a prazo",
	inter_boleto: "Inter · boleto",
	conta_pagar: "Conta a pagar",
	folha: "Folha",
};

const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

function parseISO(iso: string) {
	const [y, m, d] = iso.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d));
}

function diaCurto(iso: string) {
	const d = parseISO(iso);
	return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function rotuloDia(iso: string) {
	return `${DIAS_SEMANA[parseISO(iso).getUTCDay()]} ${diaCurto(iso)}`;
}

/** Segunda-feira da semana do dia. */
function inicioSemana(iso: string) {
	const d = parseISO(iso);
	d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
	return d.toISOString().slice(0, 10);
}

type Periodo = {
	chave: string;
	rotulo: string;
	stone: number;
	estimado: number;
	inter: number;
	saidas: number;
	resultado: number;
	acumulado: number;
	itens: ItemFluxo[];
};

function montarPeriodos(
	itens: ItemFluxo[],
	hoje: string,
	ate: string,
	porSemana: boolean,
	saldoInicial: number,
): Periodo[] {
	const mapa = new Map<string, Periodo>();
	// Todos os dias aparecem, mesmo sem movimento, para o acumulado fazer sentido.
	for (let d = parseISO(hoje); d <= parseISO(ate); d.setUTCDate(d.getUTCDate() + 1)) {
		const iso = d.toISOString().slice(0, 10);
		const chave = porSemana ? inicioSemana(iso) : iso;
		if (!mapa.has(chave)) {
			const fim = porSemana
				? [...Array(7)].map((_, i) => {
						const x = parseISO(chave);
						x.setUTCDate(x.getUTCDate() + i);
						return x.toISOString().slice(0, 10);
					})[6]
				: iso;
			mapa.set(chave, {
				chave,
				rotulo: porSemana
					? `${diaCurto(chave < hoje ? hoje : chave)} a ${diaCurto(fim > ate ? ate : fim)}`
					: rotuloDia(iso),
				stone: 0,
				estimado: 0,
				inter: 0,
				saidas: 0,
				resultado: 0,
				acumulado: 0,
				itens: [],
			});
		}
	}
	for (const i of itens) {
		const p = mapa.get(porSemana ? inicioSemana(i.data) : i.data);
		if (!p) continue;
		p[colunaDe(i.origem)] += i.valor;
		p.itens.push(i);
	}
	let acumulado = saldoInicial;
	return [...mapa.values()].map((p) => {
		p.resultado = p.stone + p.estimado + p.inter - p.saidas;
		acumulado += p.resultado;
		p.acumulado = acumulado;
		p.itens.sort((a, b) =>
			a.tipo !== b.tipo ? (a.tipo === "entrada" ? -1 : 1) : a.data.localeCompare(b.data) || b.valor - a.valor,
		);
		return p;
	});
}

function Valor({ v, sinal = false }: { v: number; sinal?: boolean }) {
	if (Math.abs(v) < 0.005) return <span className='text-muted-foreground'>—</span>;
	return (
		<span className={sinal ? (v < 0 ? "text-red-600" : "text-green-700") : undefined}>
			{formatCurrencyBRL(v)}
		</span>
	);
}

export default function FluxoCaixa({ loaderData }: Route.ComponentProps) {
	const { dias, loja, status, fluxo, saldos, realizado } = loaderData;
	// Os saldos não têm loja: só entram na visão de todas as lojas.
	const saldoHoje = saldos.reduce((s, x) => s + x.valor, 0) + realizado.recebido - realizado.pago;
	const saldoInicial = loja === "todas" && saldos.length ? saldoHoje : 0;
	const [searchParams, setSearchParams] = useSearchParams();
	const [porSemana, setPorSemana] = useState(false);
	const [abertos, setAbertos] = useState<Set<string>>(new Set());
	const [verAtrasados, setVerAtrasados] = useState(false);
	const fetcher = useFetcher<typeof action>();
	const revalidator = useRevalidator();

	const sincronizando = fetcher.state !== "idle";
	const ultimoLote = fetcher.data?.sincronizacao;
	// A primeira carga da Stone vem em lotes: continua sozinho enquanto não houver erro.
	useEffect(() => {
		if (fetcher.state !== "idle" || !ultimoLote) return;
		if (ultimoLote.restantes > 0 && ultimoLote.erros.length === 0 && ultimoLote.baixados > 0) {
			fetcher.submit({ intent: "sincronizar" }, { method: "post" });
		}
	}, [fetcher.state, ultimoLote]);

	const periodos = useMemo(
		() => montarPeriodos(fluxo.itens, fluxo.hoje, fluxo.ate, porSemana, saldoInicial),
		[fluxo, porSemana, saldoInicial],
	);
	const totais = useMemo(() => {
		const t = { stone: 0, estimado: 0, inter: 0, saidas: 0 };
		for (const p of periodos) {
			t.stone += p.stone;
			t.estimado += p.estimado;
			t.inter += p.inter;
			t.saidas += p.saidas;
		}
		return { ...t, entradas: t.stone + t.estimado + t.inter, resultado: t.stone + t.estimado + t.inter - t.saidas };
	}, [periodos]);
	const atrasoReceber = fluxo.atrasados.filter((i) => i.tipo === "entrada").reduce((s, i) => s + i.valor, 0);
	const atrasoPagar = fluxo.atrasados.filter((i) => i.tipo === "saida").reduce((s, i) => s + i.valor, 0);

	const pendentes = status.reduce((s, m) => s + m.pendentes, 0);
	const comChave = status.filter((m) => m.temChave);
	const ultimoDiaStone = comChave.map((m) => m.ultimoDia).filter(Boolean).sort()[0] ?? null;
	const lojasSemStone = LOJAS.filter((l) => !comChave.some((m) => m.loja === l));

	function atualizarParametro(nome: string, valor: string, padrao: string) {
		const params = new URLSearchParams(searchParams);
		if (valor === padrao) params.delete(nome);
		else params.set(nome, valor);
		setSearchParams(params);
	}

	function alternar(chave: string) {
		setAbertos((atual) => {
			const novo = new Set(atual);
			if (novo.has(chave)) novo.delete(chave);
			else novo.add(chave);
			return novo;
		});
	}

	return (
		<div className='container mx-auto flex flex-col gap-4'>
			<div className='flex flex-wrap items-center gap-4'>
				<h1 className='text-2xl font-bold'>Fluxo de caixa</h1>
				<Select value={String(dias)} onValueChange={(v) => atualizarParametro("dias", v, "30")}>
					<SelectTrigger className='w-[150px]'>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{OPCOES_DIAS.map((d) => (
							<SelectItem key={d} value={String(d)}>
								Próximos {d} dias
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Select value={loja} onValueChange={(v) => atualizarParametro("loja", v, "todas")}>
					<SelectTrigger className='w-[140px]'>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value='todas'>Todas as lojas</SelectItem>
						{LOJAS.map((l) => (
							<SelectItem key={l} value={l}>
								{l}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Select value={porSemana ? "semana" : "dia"} onValueChange={(v) => setPorSemana(v === "semana")}>
					<SelectTrigger className='w-[130px]'>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value='dia'>Por dia</SelectItem>
						<SelectItem value='semana'>Por semana</SelectItem>
					</SelectContent>
				</Select>
			</div>

			<div className='flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm'>
				<span className='font-medium'>Stone</span>
				<span className='text-muted-foreground'>
					{ultimoDiaStone ? `cartões até ${diaCurto(ultimoDiaStone)} · ` : "ainda sem dados · "}
					{comChave.map((m) => m.loja).join(", ")}
					{lojasSemStone.length ? ` · ${lojasSemStone.join(", ")} estimado pelo PDV (sem chave)` : ""}
				</span>
				{pendentes > 0 || sincronizando ? (
					<Button
						size='sm'
						variant='outline'
						disabled={sincronizando}
						onClick={() => fetcher.submit({ intent: "sincronizar" }, { method: "post" })}>
						<RefreshCw className={sincronizando ? "size-4 animate-spin" : "size-4"} />
						{sincronizando
							? `Baixando da Stone${ultimoLote ? ` (faltam ${ultimoLote.restantes})` : "…"}`
							: `Baixar ${pendentes} ${pendentes === 1 ? "dia" : "dias"} da Stone`}
					</Button>
				) : null}
				{!sincronizando && ultimoLote && ultimoLote.restantes === 0 && ultimoLote.erros.length === 0 ? (
					<Button size='sm' variant='ghost' onClick={() => revalidator.revalidate()}>
						Concluído — atualizar a tela
					</Button>
				) : null}
				{ultimoLote?.erros.length ? (
					<span className='text-red-600'>Erro ao baixar: {ultimoLote.erros.join(" · ")}</span>
				) : null}
			</div>

			<QuadroSaldos saldos={saldos} realizado={realizado} hoje={fluxo.hoje} filtroLoja={loja !== "todas"} />

			<div className='grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4'>
				<Card>
					<CardHeader>
						<CardDescription>Entradas previstas</CardDescription>
						<CardTitle className='text-xl font-light font-mono tabular-nums text-green-700'>
							{formatCurrencyBRL(totais.entradas)}
						</CardTitle>
						<CardDescription className='text-xs'>
							Stone {formatCurrencyBRL(totais.stone)} · estimado {formatCurrencyBRL(totais.estimado)} · Inter{" "}
							{formatCurrencyBRL(totais.inter)}
						</CardDescription>
					</CardHeader>
				</Card>
				<Card>
					<CardHeader>
						<CardDescription>Saídas previstas</CardDescription>
						<CardTitle className='text-xl font-light font-mono tabular-nums text-red-600'>
							{formatCurrencyBRL(totais.saidas)}
						</CardTitle>
						<CardDescription className='text-xs'>Contas a pagar e folha em aberto</CardDescription>
					</CardHeader>
				</Card>
				<Card>
					<CardHeader>
						<CardDescription>{saldoInicial ? "Saldo no fim do período" : "Resultado do período"}</CardDescription>
						<CardTitle
							className={`text-xl font-light font-mono tabular-nums ${saldoInicial + totais.resultado < 0 ? "text-red-600" : "text-green-700"}`}>
							{formatCurrencyBRL(saldoInicial + totais.resultado)}
						</CardTitle>
						<CardDescription className='text-xs'>
							{saldoInicial
								? `Saldo ${formatCurrencyBRL(saldoInicial)} + entradas − saídas (${formatCurrencyBRL(totais.resultado)})`
								: "Entradas − saídas, sem saldo de banco"}
						</CardDescription>
					</CardHeader>
				</Card>
				<Card
					className={fluxo.atrasados.length ? "cursor-pointer hover:bg-muted/40" : undefined}
					onClick={() => fluxo.atrasados.length && setVerAtrasados((v) => !v)}>
					<CardHeader>
						<CardDescription>Em atraso (fora do fluxo)</CardDescription>
						<CardTitle className='text-base font-light font-mono tabular-nums'>
							<span className='text-green-700'>a receber {formatCurrencyBRL(atrasoReceber)}</span>
							<br />
							<span className='text-red-600'>a pagar {formatCurrencyBRL(atrasoPagar)}</span>
						</CardTitle>
						{fluxo.atrasados.length ? (
							<CardDescription className='text-xs'>{verAtrasados ? "Ocultar" : "Ver"} lista</CardDescription>
						) : null}
					</CardHeader>
				</Card>
			</div>

			{verAtrasados ? (
				<Card className='p-4'>
					<ListaItens itens={[...fluxo.atrasados].sort((a, b) => a.data.localeCompare(b.data))} mostrarData />
				</Card>
			) : null}

			<div className='rounded-md border'>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{porSemana ? "Semana" : "Dia"}</TableHead>
							<TableHead className='text-right'>Cartões Stone</TableHead>
							<TableHead className='text-right'>Cartões estimados</TableHead>
							<TableHead className='text-right'>Inter</TableHead>
							<TableHead className='text-right'>Saídas</TableHead>
							<TableHead className='text-right'>Resultado</TableHead>
							<TableHead className='text-right'>Acumulado</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody className='font-mono tabular-nums'>
						{periodos.map((p) => {
							const aberto = abertos.has(p.chave);
							const fimDeSemana = !porSemana && [0, 6].includes(parseISO(p.chave).getUTCDay());
							return (
								<Fragment key={p.chave}>
									<TableRow
										className={`cursor-pointer ${fimDeSemana ? "bg-muted/40" : ""}`}
										onClick={() => p.itens.length && alternar(p.chave)}>
										<TableCell className='font-sans'>
											<span className='inline-flex items-center gap-1'>
												{p.itens.length ? (
													aberto ? (
														<ChevronDown className='size-4' />
													) : (
														<ChevronRight className='size-4' />
													)
												) : (
													<span className='inline-block size-4' />
												)}
												{p.rotulo}
												{p.chave === fluxo.hoje ? <Badge variant='outline'>hoje</Badge> : null}
											</span>
										</TableCell>
										<TableCell className='text-right'>
											<Valor v={p.stone} />
										</TableCell>
										<TableCell className='text-right text-muted-foreground'>
											<Valor v={p.estimado} />
										</TableCell>
										<TableCell className='text-right'>
											<Valor v={p.inter} />
										</TableCell>
										<TableCell className='text-right text-red-600'>
											<Valor v={p.saidas} />
										</TableCell>
										<TableCell className='text-right'>
											<Valor v={p.resultado} sinal />
										</TableCell>
										<TableCell className='text-right'>
											<Valor v={p.acumulado} sinal />
										</TableCell>
									</TableRow>
									{aberto ? (
										<TableRow className='hover:bg-transparent'>
											<TableCell colSpan={7} className='bg-muted/20 font-sans'>
												<ListaItens itens={p.itens} mostrarData={porSemana} />
											</TableCell>
										</TableRow>
									) : null}
								</Fragment>
							);
						})}
					</TableBody>
					<TableFooter className='font-mono tabular-nums'>
						<TableRow>
							<TableCell className='font-sans'>Total</TableCell>
							<TableCell className='text-right'>{formatCurrencyBRL(totais.stone)}</TableCell>
							<TableCell className='text-right'>{formatCurrencyBRL(totais.estimado)}</TableCell>
							<TableCell className='text-right'>{formatCurrencyBRL(totais.inter)}</TableCell>
							<TableCell className='text-right'>{formatCurrencyBRL(totais.saidas)}</TableCell>
							<TableCell className='text-right'>
								<Valor v={totais.resultado} sinal />
							</TableCell>
							<TableCell />
						</TableRow>
					</TableFooter>
				</Table>
			</div>
			<p className='text-xs text-muted-foreground'>
				Cartões Stone: valor líquido e data informados pela Stone. Cartões estimados: vendas do PDV que a Stone
				ainda não informou, com débito em 1 dia e crédito em 30 (taxa estimada). Inter: boletos e cobranças a
				receber pelo vencimento.
				{loja !== "todas"
					? " Com filtro de loja, ficam de fora a folha, as contas sem loja e os boletos da conta Matriz do Inter."
					: ""}
			</p>
		</div>
	);
}

function ListaItens({ itens, mostrarData }: { itens: ItemFluxo[]; mostrarData?: boolean }) {
	return (
		<ul className='divide-y text-sm'>
			{itens.map((i, idx) => (
				<li key={idx} className='flex items-center gap-3 py-1.5'>
					{mostrarData ? (
						<span className='w-20 shrink-0 text-muted-foreground'>{rotuloDia(i.data)}</span>
					) : null}
					<span className='w-40 shrink-0 text-muted-foreground'>{ROTULO_ORIGEM[i.origem]}</span>
					<span className='w-12 shrink-0 text-muted-foreground'>{i.loja ?? ""}</span>
					<span className='min-w-0 flex-1 truncate'>{i.descricao}</span>
					<span
						className={`w-32 shrink-0 text-right font-mono tabular-nums ${i.tipo === "saida" ? "text-red-600" : "text-green-700"}`}>
						{i.tipo === "saida" ? "−" : ""}
						{formatCurrencyBRL(i.valor)}
					</span>
				</li>
			))}
		</ul>
	);
}

/** Aceita "1.234,56", "1234,56" ou "1234.56". */
function parseValorBR(texto: string) {
	const t = texto.trim().replace(/[R$\s]/g, "");
	if (!t) return Number.NaN;
	const normalizado = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
	return Number(normalizado);
}

function QuadroSaldos({
	saldos,
	realizado,
	hoje,
	filtroLoja,
}: {
	saldos: Saldo[];
	realizado: { recebido: number; pago: number };
	hoje: string;
	filtroLoja: boolean;
}) {
	const fetcher = useFetcher<typeof action>();
	const [editando, setEditando] = useState(false);
	const [linhas, setLinhas] = useState<{ conta: string; valor: string; data: string }[]>([]);
	const total = saldos.reduce((s, x) => s + x.valor, 0);
	const datas = [...new Set(saldos.map((s) => s.data))].sort();
	const saldoHoje = total + realizado.recebido - realizado.pago;

	function abrir() {
		setLinhas(
			saldos.length
				? saldos.map((s) => ({ conta: s.conta, valor: s.valor.toFixed(2).replace(".", ","), data: hoje }))
				: [{ conta: "", valor: "", data: INICIO_FLUXO }],
		);
		setEditando(true);
	}

	function salvar() {
		const lista = linhas
			.filter((l) => l.conta.trim() && l.valor.trim())
			.map((l) => ({ conta: l.conta, valor: parseValorBR(l.valor), data: l.data }));
		if (lista.some((l) => !Number.isFinite(l.valor))) return;
		fetcher.submit({ intent: "saldos", saldos: JSON.stringify(lista) }, { method: "post" });
		setEditando(false);
	}

	const invalido = linhas.some((l) => l.valor.trim() && !Number.isFinite(parseValorBR(l.valor)));

	if (!editando) {
		return (
			<div className='flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm'>
				<span className='font-medium'>Saldos</span>
				{saldos.length ? (
					<>
						<span className='text-muted-foreground'>
							{saldos.map((s) => `${s.conta} ${formatCurrencyBRL(s.valor)}`).join(" · ")}
						</span>
						<span className='font-mono tabular-nums'>
							= {formatCurrencyBRL(total)} em {datas.map(diaCurto).join(", ")}
						</span>
						{datas[0] && datas[0] < hoje ? (
							<span className='font-mono tabular-nums'>
								+ recebido {formatCurrencyBRL(realizado.recebido)} − pago {formatCurrencyBRL(realizado.pago)} até
								ontem = <strong>{formatCurrencyBRL(saldoHoje)} hoje</strong>
							</span>
						) : null}
						{datas.length > 1 ? (
							<span className='text-amber-600'>
								saldos com datas diferentes: o recebido/pago é contado a partir de {diaCurto(datas[0])}
							</span>
						) : null}
						{filtroLoja ? <span className='text-muted-foreground'>(não entra no filtro por loja)</span> : null}
					</>
				) : (
					<span className='text-muted-foreground'>
						nenhum informado — o acumulado parte de zero
					</span>
				)}
				<Button size='sm' variant='outline' onClick={abrir}>
					<Pencil className='size-4' /> {saldos.length ? "Atualizar saldos" : "Informar saldos"}
				</Button>
			</div>
		);
	}

	return (
		<div className='flex flex-col gap-2 rounded-md border p-3 text-sm'>
			<span className='font-medium'>Saldos (bancos e dinheiro em caixa)</span>
			<span className='text-xs text-muted-foreground'>
				Saldo no início do dia informado, antes dos movimentos dele. O que foi lançado em Receitas e pago em
				Despesas a partir dessa data é somado até ontem.
			</span>
			{linhas.map((l, i) => (
				<div key={i} className='flex flex-wrap items-center gap-2'>
					<Input
						placeholder='Conta (ex.: Inter Matriz, Bradesco, Caixa QI)'
						value={l.conta}
						onChange={(e) => setLinhas((ls) => ls.map((x, j) => (j === i ? { ...x, conta: e.target.value } : x)))}
						className='w-[260px]'
					/>
					<Input
						placeholder='0,00'
						inputMode='decimal'
						value={l.valor}
						onChange={(e) => setLinhas((ls) => ls.map((x, j) => (j === i ? { ...x, valor: e.target.value } : x)))}
						className='w-[140px] text-right font-mono'
					/>
					<Input
						type='date'
						value={l.data}
						onChange={(e) => setLinhas((ls) => ls.map((x, j) => (j === i ? { ...x, data: e.target.value } : x)))}
						className='w-[150px]'
					/>
					<Button
						size='icon'
						variant='ghost'
						aria-label='Remover conta'
						onClick={() => setLinhas((ls) => ls.filter((_, j) => j !== i))}>
						<Trash2 className='size-4' />
					</Button>
				</div>
			))}
			<div className='flex flex-wrap items-center gap-2'>
				<Button
					size='sm'
					variant='outline'
					onClick={() => setLinhas((ls) => [...ls, { conta: "", valor: "", data: ls[0]?.data ?? INICIO_FLUXO }])}>
					<Plus className='size-4' /> Conta
				</Button>
				<Button size='sm' onClick={salvar} disabled={invalido || fetcher.state !== "idle"}>
					Salvar
				</Button>
				<Button size='sm' variant='ghost' onClick={() => setEditando(false)}>
					Cancelar
				</Button>
				{invalido ? <span className='text-red-600'>Valor inválido</span> : null}
			</div>
		</div>
	);
}
