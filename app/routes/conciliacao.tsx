import { useState } from "react";
import { useFetcher, useSearchParams } from "react-router";
import {
	Check,
	ChevronDown,
	ChevronRight,
	CircleCheck,
	CreditCard,
	Landmark,
	QrCode,
	RefreshCw,
	TriangleAlert,
} from "lucide-react";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/conciliacao";
import { dataCivilISO, obterHojeDataCivilUTC, parseDataCivilISO, somarDiasCivil } from "~/lib/mes-ano";
import { formatCurrencyBRL } from "~/lib/formatters";
import {
	DIAS_ANTES_PIX_ANTECIPADO,
	DIAS_ANTES_PIX_PELO_NOME,
	DIAS_DEPOIS_PIX_PELO_DOCUMENTO,
	INICIO_FLUXO,
} from "~/lib/fluxo";
import {
	confirmarCartao,
	lancarCobrancaStone,
	explicarDiferencaCartao,
	desfazerExplicacaoCartao,
	confirmarPix,
	getConferenciaCartao,
	getConferenciaPix,
	getDiasCartao,
	getDiasPix,
	lerExtratosInter,
	type ConferenciaCartao,
	type DiaVendaCartao,
	type ConferenciaPix,
	type DepositoMaquina,
	type DiaCartao,
	type DiaPix,
} from "~/models/conciliacao.server";
import { sincronizarStone, statusStone, type StatusMaquinaStone } from "~/models/stone.server";
import { usuarioContexto } from "~/models/sessao.server";
import { Input } from "~/components/ui/input";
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
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";

export function meta({}: Route.MetaArgs) {
	return [{ title: "Conciliação" }, { name: "description", content: "Conciliação dos recebimentos" }];
}

const OPCOES_DIAS = [7, 15, 30, 60];
/** Mesma regra do fluxo de caixa: cada carregamento baixa sozinho até 12 arquivos. */
const AUTO_SINCRONIZAR_ATE = 12;

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url);
	const diasParam = Number(url.searchParams.get("dias"));
	const dias = OPCOES_DIAS.includes(diasParam) ? diasParam : 15;
	const hoje = obterHojeDataCivilUTC();
	const desde = dataCivilISO(somarDiasCivil(hoje, -(dias - 1)));
	const de = desde < INICIO_FLUXO ? INICIO_FLUXO : desde;

	let status = await statusStone();
	const pendentes = status.reduce((s, m) => s + m.pendentes, 0);
	if (pendentes > 0) {
		await sincronizarStone(AUTO_SINCRONIZAR_ATE);
		status = await statusStone();
	}
	// O extrato de hoje ainda está incompleto: o pix vai até ontem.
	const ontem = dataCivilISO(somarDiasCivil(hoje, -1));
	// Uma leitura do extrato para a lista e a conferência; começa antes porque o
	// pix antecipado pode ter entrado dias antes da venda.
	const inicioExtrato = dataCivilISO(somarDiasCivil(parseDataCivilISO(de) ?? hoje, -DIAS_ANTES_PIX_PELO_NOME));
	const extratos = await lerExtratosInter(inicioExtrato, ontem);
	const [cartoes, pix, conferencia, conferenciaPix] = await Promise.all([
		getDiasCartao(de, dataCivilISO(hoje)),
		getDiasPix(de, ontem, extratos),
		getConferenciaCartao(de, new Map(status.map((s) => [s.stoneCode, s.ultimoDia]))),
		getConferenciaPix(de, ontem, extratos),
	]);
	return { dias, status, cartoes, pix, conferencia, conferenciaPix };
}

function texto(formData: FormData, campo: string) {
	const v = formData.get(campo);
	return typeof v === "string" ? v.trim() : "";
}

export async function action({ request, context }: Route.ActionArgs) {
	const formData = await request.formData();
	const intent = texto(formData, "intent");
	try {
		if (intent === "cartao") {
			await confirmarCartao(texto(formData, "stoneCode"), texto(formData, "dia"));
		} else if (intent === "cartoes") {
			const lista = JSON.parse(texto(formData, "itens") || "[]") as { stoneCode: string; dia: string }[];
			for (const c of lista) await confirmarCartao(c.stoneCode, c.dia);
		} else if (intent === "explicarDiferenca") {
			await explicarDiferencaCartao(
				texto(formData, "loja"),
				texto(formData, "dia"),
				texto(formData, "motivo"),
				context.get(usuarioContexto).nome,
			);
		} else if (intent === "desfazerExplicacao") {
			await desfazerExplicacaoCartao(texto(formData, "loja"), texto(formData, "dia"));
		} else if (intent === "cobrancaStone") {
			await lancarCobrancaStone(texto(formData, "stoneCode"), texto(formData, "dia"), texto(formData, "evento"));
		} else if (intent === "pix") {
			const excluir = JSON.parse(texto(formData, "excluir") || "[]") as string[];
			await confirmarPix(texto(formData, "conta"), texto(formData, "dia"), excluir);
		} else if (intent === "pixs") {
			const lista = JSON.parse(texto(formData, "itens") || "[]") as { conta: string; dia: string; excluir: string[] }[];
			for (const p of lista) await confirmarPix(p.conta, p.dia, p.excluir);
		} else if (intent === "sincronizar") {
			const r = await sincronizarStone(45);
			if (r.erros.length) return { erro: r.erros.join(" · ") };
		}
	} catch (e) {
		return { erro: e instanceof Error ? e.message : String(e) };
	}
	return { erro: null };
}

// ---------------------------------------------------------------------------
// Formatação
// ---------------------------------------------------------------------------

const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const DIAS_SEMANA_LONGO = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

function partesDia(iso: string) {
	const [y, m, d] = iso.split("-").map(Number);
	return { semana: new Date(Date.UTC(y, m - 1, d)).getUTCDay(), dd: String(d).padStart(2, "0"), mm: String(m).padStart(2, "0") };
}
function rotuloDia(iso: string) {
	const p = partesDia(iso);
	return `${DIAS_SEMANA[p.semana]} ${p.dd}/${p.mm}`;
}
function rotuloDiaLongo(iso: string) {
	const p = partesDia(iso);
	return `${DIAS_SEMANA_LONGO[p.semana]}, ${p.dd}/${p.mm}`;
}

/** Diferença de centavos é arredondamento: não conta como divergência. */
const TOLERANCIA = 0.05;

const NOME_TIPO: Record<string, string> = { debito: "débito", credito: "crédito", "pre-pago": "pré-pago" };
const NOME_CONTA_INTER: Record<string, string> = { MATRIZ: "Matriz", NRT: "NRT", SDS: "SDS" };

const COR_LOJA: Record<string, string> = {
	QI: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300",
	QNE: "border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-300",
	NRT: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
	SDS: "border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-900 dark:bg-orange-950/40 dark:text-orange-300",
};

function Loja({ loja }: { loja: string }) {
	return (
		<span className={cn("inline-flex h-6 items-center rounded-md border px-2 text-xs font-semibold", COR_LOJA[loja] ?? "bg-muted")}>
			{loja}
		</span>
	);
}

function Valor({ valor, className }: { valor: number; className?: string }) {
	return <span className={cn("font-mono tabular-nums", className)}>{formatCurrencyBRL(valor)}</span>;
}

function Lancada({ children = "lançada" }: { children?: React.ReactNode }) {
	return (
		<span className='inline-flex items-center gap-1 text-sm font-medium text-emerald-700 dark:text-emerald-400'>
			<Check className='size-4' />
			{children}
		</span>
	);
}

function Erro({ children }: { children: React.ReactNode }) {
	return <p className='rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700'>{children}</p>;
}

/** Cartão de conferência: verde quando está tudo certo, âmbar com os detalhes quando não. */
function Alerta({
	ok,
	titulo,
	resumo,
	children,
}: {
	ok: boolean;
	titulo: string;
	resumo: React.ReactNode;
	children?: React.ReactNode;
}) {
	const [aberto, setAberto] = useState(false);
	return (
		<div
			className={cn(
				"rounded-xl border p-4",
				ok
					? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-900 dark:bg-emerald-950/20"
					: "border-amber-200 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/20",
			)}>
			<div className='flex items-start gap-3'>
				{ok ? (
					<CircleCheck className='mt-0.5 size-5 shrink-0 text-emerald-600' />
				) : (
					<TriangleAlert className='mt-0.5 size-5 shrink-0 text-amber-600' />
				)}
				<div className='min-w-0 flex-1'>
					<p className='font-medium'>{titulo}</p>
					<div className='text-sm text-muted-foreground'>{resumo}</div>
				</div>
				{children ? (
					<Button size='sm' variant='outline' className='shrink-0 bg-background' onClick={() => setAberto((v) => !v)}>
						{aberto ? "Esconder" : "Ver detalhes"}
					</Button>
				) : null}
			</div>
			{aberto && children ? <div className='mt-3 rounded-lg border bg-background p-2'>{children}</div> : null}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------

type Aba = "cartoes" | "pix";

export default function Conciliacao({ loaderData }: Route.ComponentProps) {
	const { dias, status, cartoes, pix, conferencia, conferenciaPix } = loaderData;
	const [searchParams, setSearchParams] = useSearchParams();
	const fetcherSync = useFetcher<typeof action>();
	// A aba fica só no navegador: trocar não recarrega a página (nem relê o extrato do Inter).
	const [aba, setAba] = useState<Aba>(() => (searchParams.get("aba") === "pix" ? "pix" : "cartoes"));
	function trocarAba(nova: Aba) {
		setAba(nova);
		const url = new URL(window.location.href);
		if (nova === "pix") url.searchParams.set("aba", "pix");
		else url.searchParams.delete("aba");
		window.history.replaceState(window.history.state, "", url);
	}

	const diasStone = status.reduce((s, m) => s + m.pendentes, 0);
	const pendentesCartao = cartoes.reduce((s, d) => s + d.maquinas.filter((m) => m.status === "pendente").length, 0);
	const alertasCartao =
		conferencia.atrasadas.length + conferencia.vendas.filter((v) => Math.abs(v.diferenca) >= TOLERANCIA && !v.explicacao?.vale).length;
	const pendentesPix = pix.dias.filter((d) => d.status === "pendente").length;
	const alertasPix =
		conferenciaPix.naoEncontrados.length + conferenciaPix.cobrancas.length + conferenciaPix.recebidosSemExtrato.length;

	function mudar(param: string, valor: string, padrao: string) {
		const params = new URLSearchParams(searchParams);
		if (valor === padrao) params.delete(param);
		else params.set(param, valor);
		setSearchParams(params, { preventScrollReset: true });
	}

	return (
		<div className='mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-6 pb-12'>
			<header className='flex flex-wrap items-end justify-between gap-4'>
				<div>
					<h1 className='text-2xl font-semibold tracking-tight'>Conciliação</h1>
					<p className='text-sm text-muted-foreground'>Confira o que entrou nos bancos e lance as receitas.</p>
				</div>
				<div className='flex flex-wrap items-center gap-2'>
					{diasStone > 0 ? (
						<fetcherSync.Form method='post'>
							<input type='hidden' name='intent' value='sincronizar' />
							<Button variant='outline' type='submit' disabled={fetcherSync.state !== "idle"}>
								<RefreshCw className={cn("size-4", fetcherSync.state !== "idle" && "animate-spin")} />
								{fetcherSync.state !== "idle"
									? "Baixando da Stone…"
									: `Baixar ${diasStone} ${diasStone === 1 ? "arquivo" : "arquivos"} da Stone`}
							</Button>
						</fetcherSync.Form>
					) : null}
					<Select value={String(dias)} onValueChange={(v) => mudar("dias", v, "15")}>
						<SelectTrigger className='w-[160px]'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{OPCOES_DIAS.map((d) => (
								<SelectItem key={d} value={String(d)}>
									Últimos {d} dias
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			</header>
			{fetcherSync.data?.erro ? <Erro>{fetcherSync.data.erro}</Erro> : null}

			<nav className='flex w-full gap-1 rounded-xl border bg-muted/50 p-1 sm:w-fit'>
				<BotaoAba ativa={aba === "cartoes"} onClick={() => trocarAba("cartoes")} icone={<CreditCard className='size-4' />}
					rotulo='Cartões' sub='Stone → Bradesco' pendentes={pendentesCartao} alertas={alertasCartao} />
				<BotaoAba ativa={aba === "pix"} onClick={() => trocarAba("pix")} icone={<QrCode className='size-4' />}
					rotulo='Pix e boletos' sub='Inter' pendentes={pendentesPix} alertas={alertasPix} />
			</nav>

			{aba === "cartoes" ? (
				<AbaCartoes cartoes={cartoes} status={status} conferencia={conferencia} />
			) : (
				<AbaPix dias={pix.dias} erros={pix.erros} conferencia={conferenciaPix} />
			)}
		</div>
	);
}

function BotaoAba({
	ativa,
	onClick,
	icone,
	rotulo,
	sub,
	pendentes,
	alertas,
}: {
	ativa: boolean;
	onClick: () => void;
	icone: React.ReactNode;
	rotulo: string;
	sub: string;
	pendentes: number;
	alertas: number;
}) {
	return (
		<button
			type='button'
			onClick={onClick}
			className={cn(
				"flex flex-1 items-center gap-3 rounded-lg px-4 py-2 text-left transition-colors sm:flex-none",
				ativa ? "bg-background shadow-sm" : "text-muted-foreground hover:bg-background/60",
			)}>
			{icone}
			<span className='flex flex-col leading-tight'>
				<span className='font-medium text-foreground'>{rotulo}</span>
				<span className='text-xs text-muted-foreground'>{sub}</span>
			</span>
			<span className='ml-1 flex gap-1'>
				{pendentes ? (
					<span className='rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground' title='A confirmar'>
						{pendentes}
					</span>
				) : null}
				{alertas ? (
					<span className='rounded-full bg-amber-500 px-2 py-0.5 text-xs font-medium text-white' title='Divergências'>
						{alertas}
					</span>
				) : null}
			</span>
		</button>
	);
}

/** Botão que confirma vários itens de uma vez (dia inteiro ou tudo). */
function ConfirmarVarios({
	intent,
	itens,
	rotulo,
	variant = "default",
}: {
	intent: "cartoes" | "pixs";
	itens: unknown[];
	rotulo: string;
	variant?: "default" | "outline";
}) {
	const fetcher = useFetcher<typeof action>();
	return (
		<fetcher.Form method='post' className='flex items-center gap-2'>
			<input type='hidden' name='intent' value={intent} />
			<input type='hidden' name='itens' value={JSON.stringify(itens)} />
			<Button type='submit' variant={variant} disabled={fetcher.state !== "idle"}>
				{fetcher.state !== "idle" ? "Lançando…" : rotulo}
			</Button>
			{fetcher.data?.erro ? <span className='text-xs text-red-600'>{fetcher.data.erro}</span> : null}
		</fetcher.Form>
	);
}

// ---------------------------------------------------------------------------
// Cartões
// ---------------------------------------------------------------------------

type ContaDoDia = {
	chave: string;
	banco: string;
	agencia: string;
	conta: string;
	titulares: string[];
	valor: number;
	depositos: number;
	maquinas: { maquina: DepositoMaquina; depositos: DepositoMaquina["depositos"]; valor: number }[];
};

/** Os depósitos do dia agrupados por conta bancária, como aparecem no extrato de cada conta. */
function contasDoDia(maquinas: DepositoMaquina[]): ContaDoDia[] {
	const porConta = new Map<string, ContaDoDia>();
	for (const m of maquinas) {
		const porContaDaMaquina = new Map<string, DepositoMaquina["depositos"]>();
		for (const dep of m.depositos) {
			const chave = `${dep.banco}|${dep.agencia}|${dep.conta}`;
			porContaDaMaquina.set(chave, [...(porContaDaMaquina.get(chave) ?? []), dep]);
		}
		for (const [chave, depositos] of porContaDaMaquina) {
			const d0 = depositos[0];
			const c = porConta.get(chave) ?? {
				chave,
				banco: d0.banco === "237" ? "Bradesco" : `Banco ${d0.banco ?? "?"}`,
				agencia: d0.agencia ?? "?",
				conta: d0.conta ?? "?",
				titulares: [],
				valor: 0,
				depositos: 0,
				maquinas: [],
			};
			const titular = m.titular.replace(/ filial$/, "");
			if (!c.titulares.includes(titular)) c.titulares.push(titular);
			const valor = depositos.reduce((s, d) => s + d.valor, 0);
			c.valor += valor;
			c.depositos += depositos.length;
			c.maquinas.push({ maquina: m, depositos, valor });
			porConta.set(chave, c);
		}
	}
	return [...porConta.values()].sort((a, b) => a.conta.localeCompare(b.conta));
}

function AbaCartoes({
	cartoes,
	status,
	conferencia,
}: {
	cartoes: DiaCartao[];
	status: StatusMaquinaStone[];
	conferencia: ConferenciaCartao;
}) {
	const pendentes = cartoes.flatMap((d) =>
		d.maquinas.filter((m) => m.status === "pendente").map((m) => ({ stoneCode: m.stoneCode, dia: d.dia, valor: m.valor })),
	);
	return (
		<div className='flex flex-col gap-6'>
			<div className='flex flex-wrap items-center justify-between gap-3'>
				<p className='max-w-3xl text-sm text-muted-foreground'>
					O que a Stone depositou em cada conta do Bradesco, dia a dia. Confirmar lança a receita de cartão na loja
					onde a máquina fica. Arquivos da Stone até{" "}
					{status.map((s) => `${s.loja} ${s.ultimoDia ? rotuloDia(s.ultimoDia) : s.temChave ? "nenhum" : "sem chave"}`).join(" · ")}.
				</p>
				{pendentes.length ? (
					<ConfirmarVarios
						intent='cartoes'
						itens={pendentes.map(({ stoneCode, dia }) => ({ stoneCode, dia }))}
						rotulo={`Confirmar todos (${pendentes.length}) · ${formatCurrencyBRL(pendentes.reduce((s, p) => s + p.valor, 0))}`}
					/>
				) : null}
			</div>

			<ConferenciaCartoes conferencia={conferencia} />

			{cartoes.length === 0 ? (
				<p className='rounded-xl border border-dashed py-10 text-center text-muted-foreground'>
					Nenhum depósito da Stone no período.
				</p>
			) : (
				cartoes.map((d) => <DiaDeCartao key={d.dia} dia={d} />)
			)}
		</div>
	);
}

function DiaDeCartao({ dia: d }: { dia: DiaCartao }) {
	const contas = contasDoDia(d.maquinas);
	const pendentes = d.maquinas.filter((m) => m.status === "pendente");
	const confereDigitado = Math.abs(d.totalDigitado - d.totalStone) < 0.01;
	return (
		<section className='overflow-hidden rounded-xl border bg-card shadow-sm'>
			<header className='flex flex-wrap items-center justify-between gap-3 border-b bg-muted/30 px-5 py-3'>
				<h2 className='text-lg font-semibold'>{rotuloDiaLongo(d.dia)}</h2>
				<div className='flex items-center gap-5'>
					<div className='text-right'>
						<div className='text-xs text-muted-foreground'>Depositado no dia</div>
						<Valor valor={d.totalStone} className='text-lg font-semibold' />
					</div>
					{pendentes.length ? (
						<ConfirmarVarios
							intent='cartoes'
							itens={pendentes.map((m) => ({ stoneCode: m.stoneCode, dia: d.dia }))}
							rotulo={pendentes.length === d.maquinas.length ? "Confirmar o dia" : `Confirmar ${pendentes.length} restantes`}
						/>
					) : (
						<Lancada>tudo lançado</Lancada>
					)}
				</div>
			</header>
			<div className='grid gap-4 p-4 md:grid-cols-2 xl:grid-cols-3'>
				{contas.map((c) => (
					<ContaBancaria key={c.chave} conta={c} dia={d.dia} />
				))}
			</div>
			{d.totalDigitado > 0 ? (
				<footer className='flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-5 py-2 text-sm'>
					<span className='text-muted-foreground'>
						Digitado à mão no dia: <Valor valor={d.totalDigitado} className='text-foreground' />
					</span>
					{confereDigitado ? (
						<Lancada>confere com a Stone</Lancada>
					) : (
						<span className='text-amber-700'>
							diferença <Valor valor={d.totalDigitado - d.totalStone} />
						</span>
					)}
				</footer>
			) : null}
		</section>
	);
}

function ContaBancaria({ conta: c, dia }: { conta: ContaDoDia; dia: string }) {
	return (
		<div className='flex flex-col rounded-lg border'>
			<div className='flex items-start justify-between gap-3 border-b bg-muted/20 px-4 py-3'>
				<div className='min-w-0'>
					<div className='flex items-center gap-1.5 font-medium'>
						<Landmark className='size-4 text-muted-foreground' />
						{c.banco} · {c.titulares.join(" / ")}
					</div>
					<div className='mt-0.5 font-mono text-xs text-muted-foreground'>
						Ag {c.agencia} · CC {c.conta}
					</div>
				</div>
				<div className='text-right'>
					<Valor valor={c.valor} className='text-xl font-semibold' />
					<div className='text-xs text-muted-foreground'>
						{c.depositos} {c.depositos === 1 ? "depósito" : "depósitos"}
					</div>
				</div>
			</div>
			<div className='divide-y'>
				{c.maquinas.map(({ maquina: m, depositos, valor }) => (
					<div key={m.stoneCode} className='px-4 py-3'>
						<div className='mb-2 flex items-center justify-between gap-2'>
							<div className='flex items-center gap-2'>
								<Loja loja={m.loja} />
								<span className='text-xs text-muted-foreground'>máquina {m.titular}</span>
							</div>
							<StatusCartao maquina={m} dia={dia} />
						</div>
						<ol className='flex flex-col'>
							{depositos.map((dep, j) => (
								<li
									key={dep.id ?? j}
									className='flex items-center justify-between rounded-md px-2 py-1 even:bg-muted/40'>
									<span className='text-xs text-muted-foreground'>{j + 1}º depósito</span>
									<Valor valor={dep.valor} className='text-[15px]' />
								</li>
							))}
						</ol>
						{c.maquinas.length > 1 || depositos.length > 1 ? (
							<div className='mt-1 flex items-center justify-between border-t border-dashed px-2 pt-1.5 text-sm'>
								<span className='text-muted-foreground'>Total {m.loja}</span>
								<Valor valor={valor} className='font-semibold' />
							</div>
						) : null}
						<DiferencaStone maquina={m} dia={dia} />
					</div>
				))}
			</div>
		</div>
	);
}

/**
 * Por que o depósito não bate com o previsto. Quando a diferença é uma cobrança
 * da própria Stone (o aluguel da máquina, R$ 79/mês na QI e na QNE), diz isso e
 * oferece lançar como despesa; senão, só avisa a diferença.
 */
function DiferencaStone({ maquina: m, dia }: { maquina: DepositoMaquina; dia: string }) {
	const somaEventos = m.eventos.reduce((s, e) => s + e.valor, 0);
	if (Math.abs(m.previsto - m.valor) < TOLERANCIA && m.eventos.length === 0) return null;
	const explicado = Math.abs(m.previsto + somaEventos - m.valor) < TOLERANCIA;
	return (
		<div className='mt-1 flex flex-col gap-1 px-2 text-xs'>
			<p className={explicado ? "text-muted-foreground" : "text-amber-700"} title='Soma das parcelas que a Stone previu pagar nesse dia'>
				A Stone previa <Valor valor={m.previsto} /> para este dia
				{explicado ? (m.eventos.length === 1 ? " e descontou:" : " e descontou/creditou:") : "."}
			</p>
			{m.eventos.map((e) => (
				<CobrancaStone key={e.id} evento={e} maquina={m} dia={dia} />
			))}
		</div>
	);
}

function CobrancaStone({
	evento: e,
	maquina: m,
	dia,
}: {
	evento: DepositoMaquina["eventos"][number];
	maquina: DepositoMaquina;
	dia: string;
}) {
	const fetcher = useFetcher<typeof action>();
	const cobranca = e.valor < 0;
	const nome = e.descricao === "Charge" ? "Cobrança da Stone" : `${e.descricao} (Stone)`;
	const devida = e.originalEm && e.originalEm !== dia ? ` · devida em ${e.originalEm.split("-").reverse().slice(0, 2).join("/")}, sem saldo no dia` : "";
	return (
		<div className='flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-2 py-1.5 dark:bg-amber-950/20'>
			<span>
				<b className='font-medium'>{nome}</b>{" "}
				<span className='text-muted-foreground'>
					{cobranca ? "(aluguel/mensalidade da máquina?)" : ""}
					{devida}
				</span>
			</span>
			<span className='flex items-center gap-2'>
				<Valor valor={e.valor} className={cobranca ? "text-red-600" : "text-emerald-700"} />
				{!cobranca ? null : e.lancada ? (
					<Lancada>despesa lançada</Lancada>
				) : (
					<fetcher.Form method='post' className='inline-flex items-center gap-2'>
						<input type='hidden' name='intent' value='cobrancaStone' />
						<input type='hidden' name='stoneCode' value={m.stoneCode} />
						<input type='hidden' name='dia' value={dia} />
						<input type='hidden' name='evento' value={e.id} />
						<Button
							size='sm'
							variant='outline'
							className='h-7 text-xs'
							type='submit'
							disabled={fetcher.state !== "idle"}
							title={`Despesa paga: conta Servicos, tipo fixo, fornecedor Stone, loja ${m.loja}`}>
							{fetcher.state !== "idle" ? "Lançando…" : "Lançar despesa"}
						</Button>
						{fetcher.data?.erro ? <span className='text-red-600'>{fetcher.data.erro}</span> : null}
					</fetcher.Form>
				)}
			</span>
		</div>
	);
}

function StatusCartao({ maquina, dia }: { maquina: DepositoMaquina; dia: string }) {
	const fetcher = useFetcher<typeof action>();
	const form = (rotulo: string, variant: "default" | "outline") => (
		<fetcher.Form method='post' className='inline-flex items-center gap-2'>
			<input type='hidden' name='intent' value='cartao' />
			<input type='hidden' name='stoneCode' value={maquina.stoneCode} />
			<input type='hidden' name='dia' value={dia} />
			<Button size='sm' variant={variant} type='submit' disabled={fetcher.state !== "idle"}>
				{rotulo}
			</Button>
			{fetcher.data?.erro ? <span className='text-xs text-red-600'>{fetcher.data.erro}</span> : null}
		</fetcher.Form>
	);
	if (maquina.status === "lancada") {
		const difere = maquina.valorLancado != null && Math.abs(maquina.valorLancado - maquina.valor) >= 0.01;
		return difere ? (
			<span className='inline-flex items-center gap-2'>
				<span className='text-xs text-amber-700'>
					lançada <Valor valor={maquina.valorLancado ?? 0} />
				</span>
				{form("Atualizar", "outline")}
			</span>
		) : (
			<Lancada />
		);
	}
	if (maquina.status === "manual") return <Badge variant='secondary'>já digitada</Badge>;
	return form("Confirmar", "default");
}

function ConferenciaCartoes({ conferencia }: { conferencia: ConferenciaCartao }) {
	const { atrasadas, vendas } = conferencia;
	const divergentes = vendas.filter((v) => Math.abs(v.diferenca) >= TOLERANCIA && !v.explicacao?.vale);
	const explicadas = vendas.filter((v) => Math.abs(v.diferenca) >= TOLERANCIA && v.explicacao?.vale);
	const totalAtrasado = atrasadas.reduce((s, p) => s + p.liquido, 0);

	return (
		<div className='grid items-start gap-4 lg:grid-cols-2'>
			<Alerta
				ok={atrasadas.length === 0}
				titulo='Previsto x depositado'
				resumo={
					atrasadas.length === 0 ? (
						"Tudo o que a Stone previu pagar até o último arquivo baixado foi depositado."
					) : (
						<>
							{atrasadas.length} {atrasadas.length === 1 ? "parcela prevista não foi paga" : "parcelas previstas não foram pagas"}:{" "}
							<Valor valor={totalAtrasado} className='font-medium text-foreground' />. Confira no portal da Stone.
						</>
					)
				}>
				{atrasadas.length ? (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Previsto</TableHead>
								<TableHead>Loja</TableHead>
								<TableHead>Venda</TableHead>
								<TableHead className='text-right'>Líquido</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{atrasadas.map((p, i) => (
								<TableRow key={`${p.stoneCode}-${p.previstaEm}-${i}`}>
									<TableCell>
										{rotuloDia(p.previstaEm)}
										<span className='block text-xs text-amber-700'>
											{p.diasAtraso} {p.diasAtraso === 1 ? "dia" : "dias"} de atraso
										</span>
									</TableCell>
									<TableCell>
										<Loja loja={p.loja} />
									</TableCell>
									<TableCell className='text-sm text-muted-foreground'>
										{p.vendaEm ? rotuloDia(p.vendaEm) : "?"} · {p.tipo ? NOME_TIPO[p.tipo] ?? p.tipo : "cartão"}
										{p.parcelas && p.parcelas > 1 ? ` · parcela ${p.parcela}/${p.parcelas}` : ""}
									</TableCell>
									<TableCell className='text-right'>
										<Valor valor={p.liquido} />
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				) : null}
			</Alerta>

			<Alerta
				ok={divergentes.length === 0}
				titulo='Vendas no cartão: PDV x maquininha'
				resumo={
					!vendas.length
						? "Ainda não há dias baixados da Stone no período."
						: divergentes.length === 0
							? "Em todos os dias, o cartão do PDV bate com o que a maquininha de cada loja passou."
							: `${divergentes.length} ${divergentes.length === 1 ? "dia com diferença" : "dias com diferença"} entre o PDV e a maquininha.`
				}>
				{divergentes.length ? (
					<>
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Dia</TableHead>
									<TableHead>Loja</TableHead>
									<TableHead className='text-right'>PDV</TableHead>
									<TableHead className='text-right'>Maquininha</TableHead>
									<TableHead className='text-right'>Diferença</TableHead>
									<TableHead />
								</TableRow>
							</TableHeader>
							<TableBody>
								{divergentes.map((v) => (
									<LinhaDiferenca key={`${v.dia}-${v.loja}`} venda={v} />
								))}
							</TableBody>
						</Table>
						<p className='px-2 pt-2 text-xs text-muted-foreground'>
							Positiva: o PDV registrou cartão que não passou na maquininha da loja. Negativa: passou na maquininha
							sem venda de cartão no PDV (lançada em outra forma, ou a venda ficou no dia seguinte).
						</p>
					</>
				) : null}
				{explicadas.length ? <DiferencasExplicadas vendas={explicadas} /> : null}
			</Alerta>
		</div>
	);
}

/** Um dia com diferença; "Explicar" abre, numa linha logo abaixo, o motivo. Ao salvar, sai dos avisos. */
function LinhaDiferenca({ venda: v }: { venda: DiaVendaCartao }) {
	const fetcher = useFetcher<typeof action>();
	const [aberto, setAberto] = useState(false);
	return (
		<>
			<TableRow className={aberto ? "border-b-0" : undefined}>
				<TableCell>{rotuloDia(v.dia)}</TableCell>
				<TableCell>
					<Loja loja={v.loja} />
				</TableCell>
				<TableCell className='text-right'>
					<Valor valor={v.pdv} />
					<span className='block text-xs text-muted-foreground'>{v.pdvVendas} vendas</span>
				</TableCell>
				<TableCell className='text-right'>
					<Valor valor={v.stone} />
					<span className='block text-xs text-muted-foreground'>{v.stoneVendas} vendas</span>
				</TableCell>
				<TableCell className='text-right font-medium text-amber-700'>
					<Valor valor={v.diferenca} />
					{v.explicacao && !v.explicacao.vale ? (
						<span className='block text-xs font-normal text-muted-foreground'>
							mudou (explicada com <Valor valor={v.explicacao.diferenca} />)
						</span>
					) : null}
				</TableCell>
				<TableCell className='text-right'>
					{aberto ? null : (
						<Button size='sm' variant='outline' className='h-7 text-xs' onClick={() => setAberto(true)}>
							Explicar
						</Button>
					)}
				</TableCell>
			</TableRow>
			{aberto ? (
				<TableRow className='hover:bg-transparent'>
					<TableCell colSpan={6} className='pt-0'>
						<fetcher.Form method='post' className='flex flex-wrap items-center gap-2'>
							<input type='hidden' name='intent' value='explicarDiferenca' />
							<input type='hidden' name='loja' value={v.loja} />
							<input type='hidden' name='dia' value={v.dia} />
							<Input
								name='motivo'
								required
								autoFocus
								defaultValue={v.explicacao?.motivo ?? ""}
								placeholder='Motivo (ex.: pagamento de conta na máquina)'
								className='h-8 min-w-0 flex-1 text-sm'
							/>
							<Button size='sm' variant='ghost' type='button' className='h-8' onClick={() => setAberto(false)}>
								Cancelar
							</Button>
							<Button size='sm' type='submit' className='h-8' disabled={fetcher.state !== "idle"}>
								{fetcher.state !== "idle" ? "Salvando…" : "Marcar como explicada"}
							</Button>
							{fetcher.data?.erro ? <span className='w-full text-xs text-red-600'>{fetcher.data.erro}</span> : null}
						</fetcher.Form>
					</TableCell>
				</TableRow>
			) : null}
		</>
	);
}

function DiferencasExplicadas({ vendas }: { vendas: DiaVendaCartao[] }) {
	return (
		<details className='mt-3 rounded-md border bg-muted/20 px-3 py-2 text-sm'>
			<summary className='cursor-pointer text-muted-foreground'>
				{vendas.length} {vendas.length === 1 ? "diferença explicada" : "diferenças explicadas"}
			</summary>
			<ul className='mt-2 flex flex-col divide-y'>
				{vendas.map((v) => (
					<DiferencaExplicada key={`${v.dia}-${v.loja}`} venda={v} />
				))}
			</ul>
		</details>
	);
}

function DiferencaExplicada({ venda: v }: { venda: DiaVendaCartao }) {
	const fetcher = useFetcher<typeof action>();
	return (
		<li className='flex items-center justify-between gap-3 py-2'>
			<span className='min-w-0'>
				<span className='flex items-center gap-2'>
					{rotuloDia(v.dia)} <Loja loja={v.loja} /> <Valor valor={v.diferenca} className='text-amber-700' />
				</span>
				<span className='block text-xs text-muted-foreground'>
					{v.explicacao?.motivo}
					{v.explicacao?.usuario ? ` · ${v.explicacao.usuario}` : ""}
				</span>
			</span>
			<fetcher.Form method='post'>
				<input type='hidden' name='intent' value='desfazerExplicacao' />
				<input type='hidden' name='loja' value={v.loja} />
				<input type='hidden' name='dia' value={v.dia} />
				<Button size='sm' variant='ghost' className='h-7 text-xs' type='submit' disabled={fetcher.state !== "idle"}>
					Desfazer
				</Button>
			</fetcher.Form>
		</li>
	);
}

// ---------------------------------------------------------------------------
// Pix e boletos
// ---------------------------------------------------------------------------

/** Desmarcados por padrão: os já desmarcados e, se ainda não lançado, os vindos de empresa do grupo. */
function excluidosPadrao(d: DiaPix) {
	return d.creditos.filter((c) => c.excluido || (d.status === "pendente" && c.proprio)).map((c) => c.id);
}

function valorPadrao(d: DiaPix) {
	const fora = new Set(excluidosPadrao(d));
	return d.creditos.filter((c) => !fora.has(c.id)).reduce((s, c) => s + c.valor, 0);
}

function AbaPix({ dias, erros, conferencia }: { dias: DiaPix[]; erros: string[]; conferencia: ConferenciaPix }) {
	const pendentes = dias.filter((d) => d.status === "pendente");
	const porDia = new Map<string, DiaPix[]>();
	for (const d of dias) porDia.set(d.dia, [...(porDia.get(d.dia) ?? []), d]);

	return (
		<div className='flex flex-col gap-6'>
			<div className='flex flex-wrap items-center justify-between gap-3'>
				<p className='max-w-3xl text-sm text-muted-foreground'>
					O que entrou em cada conta do Inter (pix e boletos), até ontem. Abra a conta e desmarque o que não é venda
					(empréstimo, aporte, transferência); o que vem de empresa do grupo já vem desmarcado. A Matriz é lançada no
					QI.
				</p>
				{pendentes.length ? (
					<ConfirmarVarios
						intent='pixs'
						itens={pendentes.map((d) => ({ conta: d.conta, dia: d.dia, excluir: excluidosPadrao(d) }))}
						rotulo={`Confirmar todos (${pendentes.length}) · ${formatCurrencyBRL(pendentes.reduce((s, d) => s + valorPadrao(d), 0))}`}
					/>
				) : null}
			</div>
			{erros.length ? <Erro>{erros.join(" · ")}</Erro> : null}

			<ConferenciaPixBoletos conferencia={conferencia} />

			{porDia.size === 0 ? (
				<p className='rounded-xl border border-dashed py-10 text-center text-muted-foreground'>
					Nenhum crédito no Inter no período.
				</p>
			) : (
				[...porDia].map(([dia, contas]) => {
					const total = contas.reduce((s, c) => s + c.creditos.reduce((t, x) => t + x.valor, 0), 0);
					return (
						<section key={dia} className='overflow-hidden rounded-xl border bg-card shadow-sm'>
							<header className='flex items-center justify-between gap-3 border-b bg-muted/30 px-5 py-3'>
								<h2 className='text-lg font-semibold'>{rotuloDiaLongo(dia)}</h2>
								<div className='text-right'>
									<div className='text-xs text-muted-foreground'>Entrou no Inter</div>
									<Valor valor={total} className='text-lg font-semibold' />
								</div>
							</header>
							<div className='divide-y'>
								{contas
									.sort((a, b) => a.conta.localeCompare(b.conta))
									.map((d) => (
										<ContaPix key={d.conta} dia={d} />
									))}
							</div>
						</section>
					);
				})
			)}
		</div>
	);
}

function ContaPix({ dia: d }: { dia: DiaPix }) {
	const fetcher = useFetcher<typeof action>();
	const [aberto, setAberto] = useState(false);
	const [fora, setFora] = useState<Set<string>>(() => new Set(excluidosPadrao(d)));
	const valor = d.creditos.filter((c) => !fora.has(c.id)).reduce((s, c) => s + c.valor, 0);
	const mudou = d.status === "lancada" && Math.abs(valor - (d.valorLancado ?? 0)) >= 0.01;
	const ocupado = fetcher.state !== "idle";

	function marcar(id: string) {
		setFora((atual) => {
			const novo = new Set(atual);
			if (novo.has(id)) novo.delete(id);
			else novo.add(id);
			return novo;
		});
	}

	const botao = (rotulo: string, variant: "default" | "outline") => (
		<fetcher.Form method='post' className='inline-flex items-center gap-2'>
			<input type='hidden' name='intent' value='pix' />
			<input type='hidden' name='conta' value={d.conta} />
			<input type='hidden' name='dia' value={d.dia} />
			<input type='hidden' name='excluir' value={JSON.stringify([...fora])} />
			<Button size='sm' variant={variant} type='submit' disabled={ocupado}>
				{rotulo}
			</Button>
			{fetcher.data?.erro ? <span className='text-xs text-red-600'>{fetcher.data.erro}</span> : null}
		</fetcher.Form>
	);

	return (
		<div>
			<div className='flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3'>
				<button
					type='button'
					onClick={() => setAberto((v) => !v)}
					className='flex min-w-0 flex-1 items-center gap-3 text-left'>
					{aberto ? (
						<ChevronDown className='size-4 shrink-0 text-muted-foreground' />
					) : (
						<ChevronRight className='size-4 shrink-0 text-muted-foreground' />
					)}
					<Loja loja={d.loja} />
					<span className='min-w-0'>
						<span className='block font-medium'>
							Inter {NOME_CONTA_INTER[d.conta] ?? d.conta} · {d.titular}
						</span>
						<span className='block text-xs text-muted-foreground'>
							{d.creditos.length} {d.creditos.length === 1 ? "crédito" : "créditos"}
							{fora.size ? ` · ${fora.size} fora da receita` : ""} · {aberto ? "esconder" : "ver lista"}
						</span>
					</span>
				</button>
				<Valor valor={valor} className='text-lg font-semibold' />
				<div className='flex w-full justify-end sm:w-auto sm:min-w-[150px]'>
					{d.status === "lancada" ? (
						mudou ? (
							<span className='inline-flex items-center gap-2'>
								<span className='text-xs text-amber-700'>
									lançada <Valor valor={d.valorLancado ?? 0} />
								</span>
								{botao("Atualizar", "outline")}
							</span>
						) : (
							<Lancada />
						)
					) : d.status === "manual" ? (
						<span className='inline-flex flex-col items-end text-sm'>
							<Badge variant='secondary'>já digitada</Badge>
							{Math.abs(d.valorDigitado - valor) >= 0.01 ? (
								<span className='text-xs text-amber-700'>
									digitado <Valor valor={d.valorDigitado} />
								</span>
							) : null}
						</span>
					) : (
						botao("Confirmar", "default")
					)}
				</div>
			</div>
			{aberto ? (
				<ul className='mx-5 mb-4 divide-y rounded-lg border'>
					{d.creditos.map((c) => {
						const desmarcado = fora.has(c.id);
						return (
							<li key={c.id}>
								<label
									className={cn(
										"flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/40",
										desmarcado && "bg-muted/30",
										d.status === "manual" && "cursor-default",
									)}>
									<input
										type='checkbox'
										className='size-4 accent-primary'
										checked={!desmarcado}
										disabled={d.status === "manual"}
										onChange={() => marcar(c.id)}
									/>
									<span className='w-12 shrink-0 font-mono text-sm text-muted-foreground tabular-nums'>
										{c.inclusao.slice(11, 16)}
									</span>
									<Valor
										valor={c.valor}
										className={cn("w-28 shrink-0 text-right text-[15px]", desmarcado && "text-muted-foreground line-through")}
									/>
									<Badge variant='outline' className='shrink-0'>
										{c.tipo === "BOLETO_COBRANCA" ? "boleto" : c.tipo.toLowerCase()}
									</Badge>
									<span className={cn("min-w-0 flex-1 truncate text-sm", desmarcado && "text-muted-foreground")}>
										{c.descricao || c.titulo}
									</span>
									{c.proprio ? (
										<span className='shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800'>empresa do grupo</span>
									) : null}
								</label>
							</li>
						);
					})}
				</ul>
			) : null}
		</div>
	);
}

function ConferenciaPixBoletos({ conferencia }: { conferencia: ConferenciaPix }) {
	const { resumo, naoEncontrados, cobrancas, recebidosSemExtrato } = conferencia;
	const totalCobrancas = cobrancas.reduce((s, c) => s + c.valor, 0);
	const comPagamento = cobrancas.filter((c) => c.pagamento).length;
	const totalNaoEncontrado = naoEncontrados.reduce((s, p) => s + p.valor, 0);

	return (
		<div className='grid items-start gap-4 lg:grid-cols-2'>
			<Alerta
				ok={naoEncontrados.length === 0}
				titulo='Pix do PDV x extrato'
				resumo={
					<>
						<span className='mt-1 flex flex-col gap-0.5'>
							{resumo.map((r) => (
								<span key={r.conta} className='flex flex-wrap gap-x-3'>
									<span className='w-40 text-foreground'>
										Inter {NOME_CONTA_INTER[r.conta] ?? r.conta} ({r.lojas.join(" + ")})
									</span>
									<span className={r.qr.achados < r.qr.total ? "text-amber-700" : ""}>
										QR {r.qr.achados}/{r.qr.total}
									</span>
									<span className={r.antecipado.achados < r.antecipado.total ? "text-amber-700" : ""}>
										antecipado {r.antecipado.achados}/{r.antecipado.total}
									</span>
								</span>
							))}
						</span>
						<span className='mt-1 block'>
							{naoEncontrados.length === 0 ? (
								"Todos os pix do PDV no período estão no extrato."
							) : (
								<>
									{naoEncontrados.length} {naoEncontrados.length === 1 ? "pix não encontrado" : "pix não encontrados"}:{" "}
									<Valor valor={totalNaoEncontrado} className='font-medium text-foreground' />.
								</>
							)}

						</span>
					</>
				}>
				{naoEncontrados.length ? (
					<div className='flex flex-col gap-3'>
						{naoEncontrados.length ? (
							<div>
								<p className='px-2 pb-1 text-sm font-medium text-amber-700'>Não encontrados: confira com a loja</p>
								<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Venda</TableHead>
									<TableHead>Loja</TableHead>
									<TableHead>Pix</TableHead>
									<TableHead className='text-right'>Valor</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{naoEncontrados.map((p, i) => (
									<TableRow key={`${p.loja}-${p.vendaNumero}-${p.forma}-${i}`}>
										<TableCell>
											{rotuloDia(p.dia)} {p.hora}
											{p.vendaNumero != null ? (
												<span className='block text-xs text-muted-foreground'>venda #{p.vendaNumero}</span>
											) : null}
										</TableCell>
										<TableCell>
											<Loja loja={p.loja} />
										</TableCell>
										<TableCell className='text-sm whitespace-normal'>
											{p.forma === "qr" ? "QR do PDV" : "antecipado"}
											{p.pagador ? <span className='block text-xs text-muted-foreground'>de {p.pagador}</span> : null}
										</TableCell>
										<TableCell className='text-right'>
											<Valor valor={p.valor} />
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
							</div>
						) : null}
						<p className='px-2 text-xs text-muted-foreground'>
							O QR casa pelo código da cobrança. O antecipado pelo valor, de até {DIAS_ANTES_PIX_ANTECIPADO} dias antes da
							venda a um dia depois, aceitando até R$ 1,00 de diferença; ou pelo nome de quem pagou, em partes ou até{" "}
							{DIAS_ANTES_PIX_PELO_NOME} dias antes; ou pelo CPF/CNPJ do cliente da venda, até{" "}
							{DIAS_DEPOIS_PIX_PELO_DOCUMENTO} dias depois. Não encontrado: o cliente pode ter pago em outra conta ou não ter
							pago.
						</p>
					</div>
				) : null}
			</Alerta>

			<Alerta
				ok={cobrancas.length === 0 && recebidosSemExtrato.length === 0}
				titulo='Boletos e cobranças do PDV'
				resumo={
					<>
						<span className='mt-1 flex flex-col gap-0.5'>
							{resumo.map((r) => (
								<span key={r.conta} className='flex flex-wrap gap-x-3'>
									<span className='w-40 text-foreground'>
										Inter {NOME_CONTA_INTER[r.conta] ?? r.conta} ({r.lojas.join(" + ")})
									</span>
									<span className={r.recebidos.achados < r.recebidos.total ? "text-amber-700" : ""}>
										recebidos no extrato {r.recebidos.achados}/{r.recebidos.total}
									</span>
								</span>
							))}
						</span>
						<span className='mt-1 block'>
							{cobrancas.length === 0 ? (
								"Nenhum boleto ou cobrança vencido sem pagamento."
							) : (
								<>
									{cobrancas.length} {cobrancas.length === 1 ? "cobrança vencida" : "cobranças vencidas"}:{" "}
									<Valor valor={totalCobrancas} className='font-medium text-foreground' />
									{comPagamento ? `, ${comPagamento} com possível pagamento no extrato` : ""}.
								</>
							)}
							{recebidosSemExtrato.length ? (
								<>
									{" "}
									{recebidosSemExtrato.length} {recebidosSemExtrato.length === 1 ? "recebida" : "recebidas"} no PDV sem
									crédito no extrato.
								</>
							) : null}
						</span>
					</>
				}>
				{cobrancas.length || recebidosSemExtrato.length ? (
					<div className='flex flex-col gap-3'>
						{cobrancas.length ? (
							<div>
								<p className='px-2 pb-1 text-sm font-medium'>Vencidas no PDV</p>
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>Vencimento</TableHead>
											<TableHead>Cliente</TableHead>
											<TableHead>No extrato</TableHead>
											<TableHead className='text-right'>Valor</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{cobrancas.map((c, i) => (
											<TableRow key={`${c.loja}-${c.vendaNumero}-${c.parcela}-${i}`}>
												<TableCell>
													{rotuloDia(c.vencimento)}
													<span
														className={cn(
															"block text-xs",
															c.situacao === "EXPIRADO" ? "text-red-700" : "text-amber-700",
														)}>
														{c.situacao === "EXPIRADO" ? "expirado" : "atrasado"}
													</span>
												</TableCell>
												<TableCell className='text-sm whitespace-normal'>
													{c.cliente ?? "Cliente"}
													<span className='block text-xs text-muted-foreground'>
														<Loja loja={c.loja} /> {c.tipo}
														{c.vendaNumero != null ? ` · venda #${c.vendaNumero}` : ""}
														{c.parcelas > 1 ? ` · parcela ${c.parcela}/${c.parcelas}` : ""}
													</span>
												</TableCell>
												<TableCell className='text-sm whitespace-normal'>
													{!c.pagamento ? (
														<span className='text-red-700'>nenhum pagamento</span>
													) : (
														<>
															<span className={c.pagamento.como === "mesmo_valor" ? "text-amber-700" : "text-emerald-700"}>
																{c.pagamento.como === "pdv_desatualizado"
																	? "pago: o PDV não atualizou"
																	: c.pagamento.como === "pago_por_fora"
																		? c.pagamento.partes?.length
																			? `pago pelo cliente direto na chave, em ${c.pagamento.partes.length} pix`
																			: "pago pelo cliente direto na chave"
																		: "pix de mesmo valor (confira quem pagou)"}
															</span>
															<span className='block text-xs text-muted-foreground'>
																{c.pagamento.partes?.length
																	? c.pagamento.partes.map((x) => `${rotuloDia(x.dia)} ${x.hora} ${formatCurrencyBRL(x.valor)}`).join(" + ")
																	: `${rotuloDia(c.pagamento.dia)} ${c.pagamento.hora} · ${formatCurrencyBRL(c.pagamento.valor)}`}
																{c.pagamento.pagador ? ` · ${c.pagamento.pagador}` : ""}
															</span>
														</>
													)}
												</TableCell>
												<TableCell className='text-right'>
													<Valor valor={c.valor} />
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							</div>
						) : null}
						{recebidosSemExtrato.length ? (
							<div>
								<p className='px-2 pb-1 text-sm font-medium text-amber-700'>Recebidas no PDV, sem crédito no extrato</p>
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>Vencimento</TableHead>
											<TableHead>Cliente</TableHead>
											<TableHead className='text-right'>Valor</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{recebidosSemExtrato.map((c, i) => (
											<TableRow key={`${c.loja}-${c.vendaNumero}-${c.parcela}-${i}`}>
												<TableCell>{rotuloDia(c.vencimento)}</TableCell>
												<TableCell className='text-sm whitespace-normal'>
													{c.cliente ?? "Cliente"}
													<span className='block text-xs text-muted-foreground'>
														<Loja loja={c.loja} /> {c.tipo}
														{c.vendaNumero != null ? ` · venda #${c.vendaNumero}` : ""}
														{c.parcelas > 1 ? ` · parcela ${c.parcela}/${c.parcelas}` : ""}
													</span>
												</TableCell>
												<TableCell className='text-right'>
													<Valor valor={c.valor} />
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							</div>
						) : null}
						<p className='px-2 text-xs text-muted-foreground'>
							O boleto pago casa pelo nosso número; o pix da cobrança, pelo código. Numa vencida sem esse pagamento,
							procura um pix do mesmo valor depois de emitida a cobrança: pelo nome do cliente é quase certo; só pelo
							valor, confira quem pagou.
						</p>
					</div>
				) : null}
			</Alerta>
		</div>
	);
}
