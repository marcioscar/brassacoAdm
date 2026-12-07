import { Fragment, useState } from "react";
import { useFetcher, useSearchParams } from "react-router";
import { ChevronDown, ChevronRight, Pencil, TriangleAlert } from "lucide-react";
import type { Route } from "./+types/caixa";
import { dataCivilISO, obterHojeDataCivilUTC, somarDiasCivil } from "~/lib/mes-ano";
import { formatCurrencyBRL, parseValorBR } from "~/lib/formatters";
import { CONTAS_DESPESA } from "~/lib/despesas";
import { INICIO_FLUXO } from "~/lib/fluxo";
import {
	ajustarReceitaCaixa,
	confirmarReceitaCaixa,
	confirmarSangria,
	getDiasCaixa,
	ignorarSangria,
	reverterIgnorarSangria,
	type DiaCaixa,
	type SangriaCaixa,
} from "~/models/caixa.server";
import { Button } from "~/components/ui/button";
import { Badge } from "~/components/ui/badge";
import { Input } from "~/components/ui/input";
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
import { TituloPagina } from "~/components/pagina";

export function meta({}: Route.MetaArgs) {
	return [{ title: "Caixa" }, { name: "description", content: "Fechamentos de caixa do PDV" }];
}

const OPCOES_DIAS = [7, 15, 30, 60];
const TIPOS = ["variavel", "fixo"] as const;

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url);
	const diasParam = Number(url.searchParams.get("dias"));
	const dias = OPCOES_DIAS.includes(diasParam) ? diasParam : 15;
	const hoje = obterHojeDataCivilUTC();
	const desde = dataCivilISO(somarDiasCivil(hoje, -(dias - 1)));
	// Nada antes do início do controle de caixa.
	const de = desde < INICIO_FLUXO ? INICIO_FLUXO : desde;
	return { dias, caixas: await getDiasCaixa(de, dataCivilISO(hoje)) };
}

function texto(formData: FormData, campo: string) {
	const v = formData.get(campo);
	return typeof v === "string" ? v.trim() : "";
}

export async function action({ request }: Route.ActionArgs) {
	const formData = await request.formData();
	const intent = texto(formData, "intent");
	try {
		if (intent === "receita") {
			await confirmarReceitaCaixa(texto(formData, "loja"), texto(formData, "dia"));
		} else if (intent === "ajustar") {
			const valor = parseValorBR(texto(formData, "valor"));
			if (!Number.isFinite(valor) || valor < 0) return { erro: "Valor inválido." };
			await ajustarReceitaCaixa(texto(formData, "loja"), texto(formData, "dia"), valor);
		} else if (intent === "receitas") {
			const lista = JSON.parse(texto(formData, "caixas") || "[]") as { loja: string; dia: string }[];
			for (const c of lista) await confirmarReceitaCaixa(c.loja, c.dia);
		} else if (intent === "sangria") {
			const conta = texto(formData, "conta");
			const tipo = texto(formData, "tipo");
			if (!(CONTAS_DESPESA as readonly string[]).includes(conta) || !(TIPOS as readonly string[]).includes(tipo)) {
				return { erro: "Conta ou tipo inválido." };
			}
			await confirmarSangria(texto(formData, "id"), conta, tipo);
		} else if (intent === "ignorar") {
			await ignorarSangria(texto(formData, "id"));
		} else if (intent === "reverter") {
			await reverterIgnorarSangria(texto(formData, "id"));
		}
	} catch (e) {
		return { erro: e instanceof Error ? e.message : String(e) };
	}
	return { erro: null };
}

const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
function rotuloDia(iso: string) {
	const [y, m, d] = iso.split("-").map(Number);
	return `${DIAS_SEMANA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

export default function Caixa({ loaderData }: Route.ComponentProps) {
	const { dias, caixas } = loaderData;
	const [searchParams, setSearchParams] = useSearchParams();
	const [soPendentes, setSoPendentes] = useState(true);
	const [abertos, setAbertos] = useState<Set<string>>(new Set());
	const fetcherTodas = useFetcher<typeof action>();

	const temPendencia = (c: DiaCaixa) =>
		(c.receita === "pendente" && c.vendasDinheiro > 0) || c.sangrias.some((s) => s.status === "pendente");
	const visiveis = soPendentes ? caixas.filter(temPendencia) : caixas;
	const receitasPendentes = caixas.filter((c) => c.receita === "pendente" && c.vendasDinheiro > 0);
	const sangriasPendentes = caixas.flatMap((c) => c.sangrias).filter((s) => s.status === "pendente");

	function alternar(k: string) {
		setAbertos((atual) => {
			const novo = new Set(atual);
			if (novo.has(k)) novo.delete(k);
			else novo.add(k);
			return novo;
		});
	}

	return (
		<div className='mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4'>
			<div className='flex flex-wrap items-end gap-4'>
				<TituloPagina titulo='Caixa' descricao='Fechamentos do PDV e sangrias para confirmar.' />
				<Select
					value={String(dias)}
					onValueChange={(v) => {
						const params = new URLSearchParams(searchParams);
						if (v === "15") params.delete("dias");
						else params.set("dias", v);
						setSearchParams(params);
					}}>
					<SelectTrigger className='w-[150px]'>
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
				<Select value={soPendentes ? "pendentes" : "todos"} onValueChange={(v) => setSoPendentes(v === "pendentes")}>
					<SelectTrigger className='w-[150px]'>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value='pendentes'>Só pendentes</SelectItem>
						<SelectItem value='todos'>Todos</SelectItem>
					</SelectContent>
				</Select>
				{receitasPendentes.length ? (
					<fetcherTodas.Form method='post'>
						<input type='hidden' name='intent' value='receitas' />
						<input
							type='hidden'
							name='caixas'
							value={JSON.stringify(receitasPendentes.map((c) => ({ loja: c.loja, dia: c.dia })))}
						/>
						<Button type='submit' disabled={fetcherTodas.state !== "idle"}>
							Confirmar {receitasPendentes.length}{" "}
							{receitasPendentes.length === 1 ? "receita" : "receitas"} (
							{formatCurrencyBRL(receitasPendentes.reduce((s, c) => s + c.vendasDinheiro, 0))})
						</Button>
					</fetcherTodas.Form>
				) : null}
			</div>
			<p className='text-sm text-muted-foreground'>
				A receita em dinheiro de cada dia é o total de vendas em dinheiro do fechamento de caixa no PDV.
				{sangriasPendentes.length
					? ` ${sangriasPendentes.length} ${sangriasPendentes.length === 1 ? "sangria pendente" : "sangrias pendentes"}: abra o dia para lançar como despesa ou ignorar.`
					: ""}
			</p>
			{fetcherTodas.data?.erro ? <p className='text-sm text-red-600'>{fetcherTodas.data.erro}</p> : null}

			<div className='overflow-hidden rounded-lg border bg-card shadow-xs'>
				<Table>
					<TableHeader className='bg-muted'>
						<TableRow>
							<TableHead>Dia</TableHead>
							<TableHead>Loja</TableHead>
							<TableHead className='text-right'>Vendas em dinheiro</TableHead>
							<TableHead className='text-right'>Contado</TableHead>
							<TableHead className='text-right'>Diferença</TableHead>
							<TableHead>Receita</TableHead>
							<TableHead>Sangrias</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{visiveis.length === 0 ? (
							<TableRow>
								<TableCell colSpan={7} className='py-6 text-center text-muted-foreground'>
									{soPendentes ? "Nada pendente no período." : "Nenhum caixa fechado no período."}
								</TableCell>
							</TableRow>
						) : null}
						{visiveis.map((c) => {
							const k = `${c.loja}|${c.dia}`;
							const aberto = abertos.has(k);
							const pend = c.sangrias.filter((s) => s.status === "pendente").length;
							return (
								<Fragment key={k}>
									<TableRow>
										<TableCell>{rotuloDia(c.dia)}</TableCell>
										<TableCell>{c.loja}</TableCell>
										<TableCell className='text-right font-mono tabular-nums'>
											{formatCurrencyBRL(c.vendasDinheiro)}
										</TableCell>
										<TableCell className='text-right font-mono tabular-nums'>
											{formatCurrencyBRL(c.contado)}
										</TableCell>
										<TableCell
											className={`text-right font-mono tabular-nums ${Math.abs(c.diferenca) >= 1 ? "text-red-600" : "text-muted-foreground"}`}>
											{formatCurrencyBRL(c.diferenca)}
										</TableCell>
										<TableCell>
											<StatusReceita caixa={c} />
										</TableCell>
										<TableCell>
											{c.sangrias.length ? (
												<button
													type='button'
													className='inline-flex items-center gap-1 text-sm hover:underline'
													onClick={() => alternar(k)}>
													{aberto ? <ChevronDown className='size-4' /> : <ChevronRight className='size-4' />}
													{c.sangrias.length} ·{" "}
													{formatCurrencyBRL(c.sangrias.reduce((s, x) => s + x.valor, 0))}
													{pend ? <Badge variant='outline'>{pend} pendente{pend > 1 ? "s" : ""}</Badge> : null}
												</button>
											) : (
												<span className='text-muted-foreground'>—</span>
											)}
										</TableCell>
									</TableRow>
									{aberto ? (
										<TableRow className='hover:bg-transparent'>
											<TableCell colSpan={7} className='bg-muted/20'>
												<ul className='divide-y'>
													{c.sangrias.map((s) => (
														<LinhaSangria key={s.id} sangria={s} />
													))}
												</ul>
											</TableCell>
										</TableRow>
									) : null}
								</Fragment>
							);
						})}
					</TableBody>
				</Table>
			</div>
		</div>
	);
}

function StatusReceita({ caixa }: { caixa: DiaCaixa }) {
	const fetcher = useFetcher<typeof action>();
	const [editando, setEditando] = useState(false);
	const ocupado = fetcher.state !== "idle";
	const atual = caixa.valorLancado ?? caixa.vendasDinheiro;
	const [valor, setValor] = useState(() => atual.toFixed(2).replace(".", ","));

	const campos = (
		<>
			<input type='hidden' name='loja' value={caixa.loja} />
			<input type='hidden' name='dia' value={caixa.dia} />
		</>
	);
	const erro = fetcher.data?.erro ? <span className='text-xs text-red-600'>{fetcher.data.erro}</span> : null;

	if (editando) {
		return (
			<fetcher.Form
				method='post'
				className='flex items-center gap-2'
				onSubmit={() => setEditando(false)}>
				{campos}
				<input type='hidden' name='intent' value='ajustar' />
				<Input
					name='valor'
					value={valor}
					onChange={(e) => setValor(e.target.value)}
					inputMode='decimal'
					autoFocus
					className='h-8 w-28 text-right font-mono'
				/>
				<Button size='sm' type='submit' disabled={ocupado}>
					Salvar
				</Button>
				<Button size='sm' variant='ghost' type='button' onClick={() => setEditando(false)}>
					Cancelar
				</Button>
			</fetcher.Form>
		);
	}

	const botaoAjustar = (
		<Button
			size='sm'
			variant='ghost'
			type='button'
			title='Ajustar o valor (caixa fechado errado no PDV)'
			onClick={() => {
				setValor(atual.toFixed(2).replace(".", ","));
				setEditando(true);
			}}>
			<Pencil className='size-4' />
		</Button>
	);

	if (caixa.receita === "lancada") {
		const difere = caixa.valorLancado != null && Math.abs(caixa.valorLancado - caixa.vendasDinheiro) >= 0.01;
		return (
			<fetcher.Form method='post' className='flex flex-wrap items-center gap-2'>
				{campos}
				<input type='hidden' name='intent' value='receita' />
				{caixa.ajustada ? (
					<Badge variant='outline' title={`PDV: ${formatCurrencyBRL(caixa.vendasDinheiro)}`}>
						ajustada {formatCurrencyBRL(caixa.valorLancado ?? 0)}
					</Badge>
				) : difere ? (
					<Badge variant='outline'>lançada {formatCurrencyBRL(caixa.valorLancado ?? 0)}</Badge>
				) : (
					<Badge variant='secondary'>lançada</Badge>
				)}
				{difere ? (
					<Button size='sm' variant='outline' type='submit' disabled={ocupado}>
						{caixa.ajustada ? "Voltar ao PDV" : "Atualizar"}
					</Button>
				) : null}
				{botaoAjustar}
				{erro}
			</fetcher.Form>
		);
	}
	if (caixa.receita === "manual") {
		const difere = Math.abs((caixa.valorLancado ?? 0) - caixa.vendasDinheiro) >= 0.01;
		return (
			<span className='inline-flex items-center gap-1 text-sm'>
				<Badge variant='secondary'>já digitada</Badge>
				{difere ? (
					<span className='text-amber-600'>{formatCurrencyBRL(caixa.valorLancado ?? 0)} ≠ PDV</span>
				) : null}
			</span>
		);
	}
	return (
		<fetcher.Form method='post' className='flex items-center gap-2'>
			{campos}
			<input type='hidden' name='intent' value='receita' />
			{caixa.vendasDinheiro > 0 ? (
				<Button size='sm' type='submit' disabled={ocupado}>
					Confirmar receita
				</Button>
			) : (
				<span className='text-muted-foreground'>sem dinheiro</span>
			)}
			{botaoAjustar}
			{erro}
		</fetcher.Form>
	);
}

function LinhaSangria({ sangria }: { sangria: SangriaCaixa }) {
	const fetcher = useFetcher<typeof action>();
	const [conta, setConta] = useState<string>("Servicos");
	const [tipo, setTipo] = useState<string>("variavel");
	const ocupado = fetcher.state !== "idle";

	return (
		<li className='flex flex-wrap items-center gap-3 py-2 text-sm'>
			<span className='w-28 shrink-0 text-right font-mono tabular-nums'>{formatCurrencyBRL(sangria.valor)}</span>
			<span className='min-w-0 flex-1 truncate'>
				{sangria.observacao}
				{sangria.operador ? <span className='text-muted-foreground'> · {sangria.operador}</span> : null}
			</span>
			{sangria.status === "lancada" ? (
				<Badge variant='secondary'>lançada em Despesas</Badge>
			) : sangria.status === "ignorada" ? (
				<fetcher.Form method='post' className='flex items-center gap-2'>
					<input type='hidden' name='intent' value='reverter' />
					<input type='hidden' name='id' value={sangria.id} />
					<Badge variant='outline'>ignorada</Badge>
					<Button size='sm' variant='ghost' type='submit' disabled={ocupado}>
						Desfazer
					</Button>
				</fetcher.Form>
			) : (
				<fetcher.Form method='post' className='flex flex-wrap items-center gap-2'>
					<input type='hidden' name='id' value={sangria.id} />
					<input type='hidden' name='conta' value={conta} />
					<input type='hidden' name='tipo' value={tipo} />
					{sangria.possivelDuplicata ? (
						<span className='inline-flex items-center gap-1 text-amber-600' title='Há uma despesa manual no mesmo dia com o mesmo valor'>
							<TriangleAlert className='size-4' /> talvez já lançada
						</span>
					) : null}
					<Select value={conta} onValueChange={(v) => v && setConta(v)}>
						<SelectTrigger className='h-8 w-[130px]'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{CONTAS_DESPESA.map((c) => (
								<SelectItem key={c} value={c}>
									{c}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select value={tipo} onValueChange={(v) => v && setTipo(v)}>
						<SelectTrigger className='h-8 w-[110px]'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value='variavel'>variável</SelectItem>
							<SelectItem value='fixo'>fixo</SelectItem>
						</SelectContent>
					</Select>
					<Button size='sm' type='submit' name='intent' value='sangria' disabled={ocupado}>
						Lançar despesa
					</Button>
					<Button size='sm' variant='ghost' type='submit' name='intent' value='ignorar' disabled={ocupado}>
						Ignorar
					</Button>
					{fetcher.data?.erro ? <span className='text-xs text-red-600'>{fetcher.data.erro}</span> : null}
				</fetcher.Form>
			)}
		</li>
	);
}
