/**
 * Peças de layout comuns a todas as telas, no estilo do Resumo (cartões
 * compactos, como no financeiro da Quattor): cabeçalho da página, cartão de
 * indicador com mini-gráfico e faixa de indicadores secundários.
 */
import { AlertCircle, TrendingDown, TrendingUp, type LucideIcon } from "lucide-react";
import { Area, AreaChart, ResponsiveContainer, Tooltip } from "recharts";
import { Card } from "~/components/ui/card";
import { cn } from "~/lib/utils";

/** Contêiner de toda tela: largura máxima e espaçamento padrão. */
export function Pagina({ className, children }: { className?: string; children: React.ReactNode }) {
	return <div className={cn("mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4", className)}>{children}</div>;
}

/** Só o título e a linha de explicação, para telas cujo cabeçalho tem os filtros ao lado. */
export function TituloPagina({ titulo, descricao }: { titulo: React.ReactNode; descricao?: React.ReactNode }) {
	return (
		<div className='min-w-0'>
			<h1 className='text-2xl font-semibold tracking-tight'>{titulo}</h1>
			{descricao ? <p className='text-sm text-muted-foreground'>{descricao}</p> : null}
		</div>
	);
}

/** Título, uma linha de explicação e as ações à direita. */
export function CabecalhoPagina({
	titulo,
	descricao,
	children,
}: {
	titulo: React.ReactNode;
	descricao?: React.ReactNode;
	children?: React.ReactNode;
}) {
	return (
		<div className='flex flex-wrap items-end justify-between gap-4'>
			<div className='min-w-0'>
				<h1 className='text-2xl font-semibold tracking-tight'>{titulo}</h1>
				{descricao ? <div className='text-sm text-muted-foreground'>{descricao}</div> : null}
			</div>
			{children ? <div className='flex flex-wrap items-center gap-2'>{children}</div> : null}
		</div>
	);
}

export const formatPct = (v: number, casas = 1) =>
	`${v.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;

/** Variação percentual contra um valor anterior, ou null quando não dá para comparar. */
export function variacao(atual: number, anterior: number) {
	if (!anterior) return null;
	const pct = ((atual - anterior) / Math.abs(anterior)) * 100;
	return Number.isFinite(pct) ? pct : null;
}

export type Tom = "azul" | "laranja" | "verde" | "vermelho" | "violeta" | "ambar" | "cinza";

/**
 * Cada tom: o quadradinho do ícone, a cor da linha do mini-gráfico e o fundo do
 * cartão (um degradê suave da cor para o branco, com a borda no mesmo tom), para
 * os cartões não ficarem todos brancos e cada número ter a sua cor.
 */
const TONS: Record<Tom, { icone: string; cor: string; cartao: string }> = {
	azul: {
		icone: "bg-blue-100/80 text-blue-700 dark:bg-blue-950/50 dark:text-blue-400",
		cor: "#1d4ed8",
		cartao: "border-blue-200/70 from-blue-100/70 dark:border-blue-950 dark:from-blue-950/30",
	},
	laranja: {
		icone: "bg-orange-100/80 text-orange-600 dark:bg-orange-950/50 dark:text-orange-400",
		cor: "#f47230",
		cartao: "border-orange-200/70 from-orange-100/70 dark:border-orange-950 dark:from-orange-950/30",
	},
	verde: {
		icone: "bg-emerald-100/80 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400",
		cor: "#10b981",
		cartao: "border-emerald-200/70 from-emerald-100/70 dark:border-emerald-950 dark:from-emerald-950/30",
	},
	vermelho: {
		icone: "bg-red-100/80 text-red-600 dark:bg-red-950/50 dark:text-red-400",
		cor: "#dc2626",
		cartao: "border-red-200/70 from-red-100/70 dark:border-red-950 dark:from-red-950/30",
	},
	violeta: {
		icone: "bg-violet-100/80 text-violet-600 dark:bg-violet-950/50 dark:text-violet-400",
		cor: "#7c3aed",
		cartao: "border-violet-200/70 from-violet-100/70 dark:border-violet-950 dark:from-violet-950/30",
	},
	ambar: {
		icone: "bg-amber-100/80 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400",
		cor: "#d97706",
		cartao: "border-amber-200/70 from-amber-100/70 dark:border-amber-950 dark:from-amber-950/30",
	},
	cinza: { icone: "bg-muted text-muted-foreground", cor: "#78716c", cartao: "from-muted/60" },
};

/** Seta + percentual + "vs out". `bomQuandoSobe` false para despesas. */
export function LinhaVariacao({
	pct,
	contra,
	bomQuandoSobe = true,
}: {
	pct: number | null;
	contra: string;
	bomQuandoSobe?: boolean;
}) {
	if (pct == null) return null;
	const sobe = pct >= 0;
	const bom = sobe === bomQuandoSobe;
	const Icone = sobe ? TrendingUp : TrendingDown;
	return (
		<>
			<span
				className={`inline-flex items-center gap-1 font-medium ${
					bom ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
				}`}>
				<Icone className='size-3.5' />
				{sobe ? "+" : "−"}
				{formatPct(Math.abs(pct))}
			</span>
			<span>vs {contra}</span>
		</>
	);
}

/** Mini-gráfico no rodapé do cartão. */
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function Sparkline({
	dados,
	cor,
	id,
	rotulos,
	formatar = reais,
}: {
	dados: number[];
	cor: string;
	id: string;
	/** O nome de cada ponto (ex.: "nov/26"): com ele, passar o mouse mostra o mês e o valor. */
	rotulos?: string[];
	formatar?: (v: number) => string;
}) {
	if (dados.length < 2) return null;
	const pontos = dados.map((v, i) => ({ i, v, rotulo: rotulos?.[i] ?? "" }));
	return (
		<div className='h-12 w-full'>
			<ResponsiveContainer width='100%' height='100%'>
				<AreaChart data={pontos} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
					<defs>
						<linearGradient id={id} x1='0' y1='0' x2='0' y2='1'>
							<stop offset='0%' stopColor={cor} stopOpacity={0.25} />
							<stop offset='100%' stopColor={cor} stopOpacity={0} />
						</linearGradient>
					</defs>
					{rotulos ? (
						<Tooltip
							cursor={{ stroke: cor, strokeOpacity: 0.35, strokeDasharray: "3 3" }}
							offset={12}
							// O cartão corta o que passa da borda: a dica fica acima da linha, dentro dele.
							position={{ y: -46 }}
							allowEscapeViewBox={{ x: false, y: true }}
							wrapperStyle={{ zIndex: 20, outline: "none" }}
							content={({ active, payload }) => {
								const p = payload?.[0]?.payload as { v: number; rotulo: string } | undefined;
								if (!active || !p) return null;
								return (
									<div className='rounded-md border bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap shadow-md'>
										<div className='text-muted-foreground capitalize'>{p.rotulo}</div>
										<div className={cn("font-semibold tabular-nums", p.v < 0 && "text-red-600")}>{formatar(p.v)}</div>
									</div>
								);
							}}
						/>
					) : null}
					<Area
						dataKey='v'
						type='monotone'
						stroke={cor}
						strokeWidth={1.5}
						fill={`url(#${id})`}
						isAnimationActive={false}
						activeDot={rotulos ? { r: 3, fill: cor, strokeWidth: 0 } : false}
					/>
				</AreaChart>
			</ResponsiveContainer>
		</div>
	);
}

/** Cartão compacto: título, ícone, número, uma linha e, se houver, o mini-gráfico. */
export function Kpi({
	titulo,
	icone: Icone,
	tom = "cinza",
	valor,
	valorClasse,
	linha,
	historico,
	historicoRotulos,
	erro,
}: {
	titulo: string;
	icone?: LucideIcon;
	tom?: Tom;
	valor: React.ReactNode;
	valorClasse?: string;
	linha?: React.ReactNode;
	historico?: number[];
	/** O mês de cada ponto do `historico`, para mostrar ao passar o mouse. */
	historicoRotulos?: string[];
	erro?: string;
}) {
	return (
		<Card className={cn("gap-0 overflow-hidden bg-linear-to-br via-card to-card py-0 shadow-xs", TONS[tom].cartao)}>
			<div className='px-4 pt-4 pb-3'>
				<div className='flex min-h-8 items-start justify-between gap-2'>
					<p className='text-sm text-muted-foreground'>{titulo}</p>
					{Icone ? (
						<span className={`grid size-8 shrink-0 place-items-center rounded-lg ${TONS[tom].icone}`}>
							<Icone className='size-4' />
						</span>
					) : null}
				</div>
				{erro ? (
					<p className='mt-1 flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300'>
						<AlertCircle className='mt-0.5 size-4 shrink-0' />
						{erro}
					</p>
				) : (
					<>
						<p
							className={cn(
								"-mt-1 text-2xl font-semibold tracking-tight whitespace-nowrap tabular-nums",
								valorClasse,
							)}>
							{valor}
						</p>
						{linha ? (
							<div className='mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground'>{linha}</div>
						) : null}
					</>
				)}
			</div>
			{historico && !erro ? (
				<Sparkline
					dados={historico}
					rotulos={historicoRotulos}
					cor={TONS[tom].cor}
					id={`spark-${tom}-${titulo.replace(/\W/g, "")}`}
				/>
			) : null}
		</Card>
	);
}

/** Grade de cartões `Kpi` (1, 2 ou 4 por linha conforme a tela). */
export function GradeKpis({ children, colunas = 4 }: { children: React.ReactNode; colunas?: 2 | 3 | 4 }) {
	return (
		<div
			className={cn(
				"grid grid-cols-1 gap-4 sm:grid-cols-2",
				colunas === 3 && "lg:grid-cols-3",
				colunas === 4 && "xl:grid-cols-4",
			)}>
			{children}
		</div>
	);
}

/** Faixa fina com indicadores secundários lado a lado. */
export function FaixaIndicadores({ children, colunas = 4 }: { children: React.ReactNode; colunas?: 2 | 3 | 4 }) {
	return (
		<Card className='gap-0 py-0 shadow-xs'>
			<div
				className={cn(
					"grid grid-cols-2 divide-y md:divide-x md:divide-y-0",
					colunas === 2 && "md:grid-cols-2",
					colunas === 3 && "md:grid-cols-3",
					colunas === 4 && "md:grid-cols-4",
				)}>
				{children}
			</div>
		</Card>
	);
}

/** Um indicador dentro da `FaixaIndicadores`. */
export function MiniKpi({
	titulo,
	valor,
	nota,
	erro,
	valorClasse,
}: {
	titulo: string;
	valor: React.ReactNode;
	nota?: React.ReactNode;
	erro?: string;
	valorClasse?: string;
}) {
	return (
		<div className='flex min-w-0 flex-col gap-0.5 px-4 py-3'>
			<p className='text-xs text-muted-foreground'>{titulo}</p>
			{erro ? (
				<p className='text-xs text-amber-700 dark:text-amber-300'>{erro}</p>
			) : (
				<>
					<p className={cn("text-lg font-semibold tabular-nums", valorClasse)}>{valor}</p>
					{nota ? <div className='text-xs text-muted-foreground'>{nota}</div> : null}
				</>
			)}
		</div>
	);
}
