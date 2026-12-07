import { useEffect, useState } from "react";
import { data, Link, useFetcher, useNavigation, useSearchParams } from "react-router";
import { AlertCircle, CircleCheck, FileText, HandCoins, Search, TriangleAlert, Wallet } from "lucide-react";
import type { Route } from "./+types/contas_a_receber";
import { GradeKpis, Kpi, TituloPagina } from "~/components/pagina";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "~/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { formatCurrencyBRL } from "~/lib/formatters";
import { cn } from "~/lib/utils";
import {
	baixarNoPdv,
	consultarRecebiveisPdv,
	urlDoPdv,
	type ConsultaRecebiveis,
	type RecebivelPdv,
} from "~/models/pdv.server";

export function meta() {
	return [{ title: "Contas a receber · BrasSaco Financeiro" }];
}

/**
 * Contas a receber: a mesma carteira de /admin/contas-a-receber do PDV, vinda da
 * API do PDV (ver `pdv.server.ts`). A baixa também é feita pelo PDV — ele tira o
 * QR do ar ou cancela o boleto no Inter e grava quem baixou ("Financeiro").
 */
export async function loader({ request }: Route.LoaderArgs) {
	const params = new URL(request.url).searchParams;
	try {
		return { consulta: await consultarRecebiveisPdv(params), erro: null, pdv: urlDoPdv() };
	} catch (e) {
		return { consulta: null, erro: e instanceof Error ? e.message : "Falha ao consultar o PDV", pdv: urlDoPdv() };
	}
}

export async function action({ request }: Route.ActionArgs) {
	const form = await request.formData();
	const intencao = String(form.get("intencao") ?? "");
	if (intencao !== "baixar" && intencao !== "baixarPixNaChave") {
		return data({ ok: false as const, erro: "Ação desconhecida" }, { status: 400 });
	}
	const campos: Record<string, string> = { intencao };
	for (const k of ["origem", "id", "forma", "valor"]) {
		const v = form.get(k);
		if (typeof v === "string") campos[k] = v;
	}
	try {
		const r = await baixarNoPdv(campos);
		return r.ok ? { ok: true as const, baixa: r.baixa } : data({ ok: false as const, erro: r.erro }, { status: 400 });
	} catch (e) {
		return data({ ok: false as const, erro: e instanceof Error ? e.message : "Falha ao falar com o PDV" }, { status: 502 });
	}
}

type Filtro = ConsultaRecebiveis["filtro"];

const PRIMEIRO_DIA = "2000-01-01";
const ULTIMO_DIA = "2099-12-31";

const SITUACOES = [
	{ id: "abertas", rotulo: "Em aberto" },
	{ id: "vencidas", rotulo: "Só vencidas" },
	{ id: "recebidas", rotulo: "Recebidas" },
	{ id: "canceladas", rotulo: "Canceladas" },
	{ id: "todas", rotulo: "Todas" },
] as const;

// A mesma régua do PDV (`app/lib/recebiveis.ts` de lá).
const EM_ABERTO = ["A_RECEBER", "EM_PROCESSAMENTO", "ATRASADO", "PROTESTO"];
const RECEBIDAS = ["RECEBIDO", "PAGO", "MARCADO_RECEBIDO", "PAGO_NA_LOJA"];
const EXPIRADO_CONTA_DESDE = "2025-01-01";
const FORMAS = [
	{ id: "dinheiro", rotulo: "Dinheiro" },
	{ id: "pix", rotulo: "Pix" },
	{ id: "cartao", rotulo: "Cartão" },
];
const ROTULOS: Record<string, string> = {
	A_RECEBER: "A receber",
	EM_PROCESSAMENTO: "Emitindo",
	ATRASADO: "Atrasado",
	RECEBIDO: "Pago",
	PAGO: "Pago",
	CANCELADO: "Cancelado",
	EXPIRADO: "Expirado",
	PROTESTO: "Em protesto",
	MARCADO_RECEBIDO: "Baixado à mão",
	PAGO_NA_LOJA: "Pago na loja",
	FALHA_EMISSAO: "Falha na emissão",
};

/** O dia (`YYYY-MM-DD`) de uma data do PDV, no fuso de Brasília. */
function diaDe(d: string | Date) {
	return new Date(d).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

function emAberto(r: RecebivelPdv) {
	return EM_ABERTO.includes(r.situacao) || (r.situacao === "EXPIRADO" && diaDe(r.vencimento) >= EXPIRADO_CONTA_DESDE);
}

function somarDias(dia: string, n: number) {
	const [a, m, d] = dia.split("-").map(Number);
	return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

function diasEntre(de: string, ate: string) {
	return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

const dataCurta = (dia: string) => {
	const [a, m, d] = dia.split("-");
	return `${d}/${m}/${a}`;
};

export default function ContasAReceber({ loaderData }: Route.ComponentProps) {
	const { consulta, erro, pdv } = loaderData;

	return (
		<div className='mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4'>
			<TituloPagina
				titulo='Contas a receber'
				descricao='Boletos e Pix na entrega das vendas do PDV: o que falta receber, o que venceu e o que entrou.'
			/>
			{consulta ? (
				<Carteira consulta={consulta} pdv={pdv} />
			) : (
				<Card className='border-amber-300/70 shadow-xs'>
					<CardContent className='flex items-start gap-3 text-sm'>
						<AlertCircle className='mt-0.5 size-5 shrink-0 text-amber-600' />
						<div>
							<p className='font-medium'>Não deu para consultar o PDV</p>
							<p className='text-muted-foreground'>{erro}</p>
						</div>
					</CardContent>
				</Card>
			)}
		</div>
	);
}

function Carteira({ consulta, pdv }: { consulta: ConsultaRecebiveis; pdv: string | null }) {
	const { filtro, lojas, hoje, recebiveis, total, foraDoPeriodo, paginas, resumo } = consulta;
	const [params, setParams] = useSearchParams();
	const consultando = useNavigation().state === "loading";

	// Os campos vivem em estado porque os atalhos os mudam; voltam ao que a URL
	// diz depois de cada navegação.
	const [campos, setCampos] = useState(filtro);
	useEffect(() => setCampos(filtro), [filtro]);

	function aplicar(mudanca: Partial<Filtro>) {
		const p = { ...campos, ...mudanca };
		setCampos(p);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(p.de) || !/^\d{4}-\d{2}-\d{2}$/.test(p.ate) || p.ate < p.de) return;
		const novos = new URLSearchParams();
		novos.set("de", p.de);
		novos.set("ate", p.ate);
		if (p.por === "pagamento") novos.set("por", "pagamento");
		if (p.loja !== "todas") novos.set("loja", p.loja);
		if (p.numero) novos.set("numero", p.numero);
		if (p.cliente) novos.set("cliente", p.cliente);
		if (p.situacao !== "abertas") novos.set("situacao", p.situacao);
		setParams(novos);
	}

	const porPagamento = filtro.por === "pagamento";
	const periodo =
		filtro.de === PRIMEIRO_DIA && filtro.ate === ULTIMO_DIA
			? "toda a carteira"
			: filtro.de === filtro.ate
				? dataCurta(filtro.de)
				: `${filtro.de === PRIMEIRO_DIA ? "início" : dataCurta(filtro.de)} a ${filtro.ate === ULTIMO_DIA ? "fim" : dataCurta(filtro.ate)}`;

	const atalhos: { rotulo: string; ativo: boolean; mudanca: Partial<Filtro> }[] = [
		{
			rotulo: "Vencidas",
			ativo: filtro.de === PRIMEIRO_DIA && filtro.ate === somarDias(hoje, -1) && !porPagamento,
			mudanca: { por: "vencimento", de: PRIMEIRO_DIA, ate: somarDias(hoje, -1), situacao: "abertas" },
		},
		{ rotulo: "Hoje", ativo: filtro.de === hoje && filtro.ate === hoje && !porPagamento, mudanca: { por: "vencimento", de: hoje, ate: hoje } },
		{
			rotulo: "7 dias",
			ativo: filtro.de === hoje && filtro.ate === somarDias(hoje, 6) && !porPagamento,
			mudanca: { por: "vencimento", de: hoje, ate: somarDias(hoje, 6) },
		},
		{
			rotulo: "30 dias",
			ativo: filtro.de === hoje && filtro.ate === somarDias(hoje, 29) && !porPagamento,
			mudanca: { por: "vencimento", de: hoje, ate: somarDias(hoje, 29) },
		},
		{
			rotulo: "Pagos 10 dias",
			ativo: porPagamento && filtro.de === somarDias(hoje, -10) && filtro.ate === hoje,
			mudanca: { por: "pagamento", de: somarDias(hoje, -10), ate: hoje, situacao: "recebidas" },
		},
		{
			rotulo: "Tudo",
			ativo: filtro.de === PRIMEIRO_DIA && filtro.ate === ULTIMO_DIA,
			mudanca: { de: PRIMEIRO_DIA, ate: ULTIMO_DIA },
		},
	];

	const irParaPagina = (n: number) => {
		const p = new URLSearchParams(params);
		if (n <= 1) p.delete("pagina");
		else p.set("pagina", String(n));
		setParams(p);
	};

	return (
		<>
			{/* Os cartões ignoram o seletor de situação: são a repartição do período. */}
			<GradeKpis colunas={3}>
				<Kpi
					titulo='A receber'
					icone={Wallet}
					tom='azul'
					valor={formatCurrencyBRL(resumo.aberto)}
					linha={
						<span>
							{resumo.abertoQuantidade} {resumo.abertoQuantidade === 1 ? "parcela em aberto" : "parcelas em aberto"} · {periodo}
						</span>
					}
				/>
				<Kpi
					titulo='Vencido'
					icone={TriangleAlert}
					tom={resumo.vencido > 0 ? "vermelho" : "cinza"}
					valor={formatCurrencyBRL(resumo.vencido)}
					valorClasse={resumo.vencido > 0 ? "text-red-600" : ""}
					linha={
						<span>
							{resumo.vencidoQuantidade} {resumo.vencidoQuantidade === 1 ? "parcela passou do dia" : "parcelas passaram do dia"}
						</span>
					}
				/>
				<Kpi
					titulo='Recebido'
					icone={CircleCheck}
					tom='verde'
					valor={formatCurrencyBRL(resumo.recebido)}
					linha={
						<span>
							{resumo.recebidoQuantidade} {resumo.recebidoQuantidade === 1 ? "parcela paga" : "parcelas pagas"}
						</span>
					}
				/>
			</GradeKpis>

			<Card className='gap-0 py-0 shadow-xs'>
				<form
					className='flex flex-wrap items-end gap-3 p-4'
					onSubmit={(e) => {
						e.preventDefault();
						aplicar({});
					}}>
					<Campo rotulo='Período por'>
						<Select
							value={campos.por}
							onValueChange={(v) =>
								aplicar(
									v === "pagamento" ? { por: "pagamento", situacao: "recebidas" } : { por: "vencimento", situacao: "abertas" },
								)
							}>
							<SelectTrigger className='w-[130px]'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value='vencimento'>Vencimento</SelectItem>
								<SelectItem value='pagamento'>Pagamento</SelectItem>
							</SelectContent>
						</Select>
					</Campo>
					<Campo rotulo={campos.por === "pagamento" ? "Pago de" : "Vence de"}>
						<Input type='date' value={campos.de} max={campos.ate} onChange={(e) => aplicar({ de: e.target.value })} className='w-[150px]' />
					</Campo>
					<Campo rotulo='Até'>
						<Input type='date' value={campos.ate} min={campos.de} onChange={(e) => aplicar({ ate: e.target.value })} className='w-[150px]' />
					</Campo>
					<Campo rotulo='Loja'>
						<Select value={campos.loja} onValueChange={(v) => aplicar({ loja: v })}>
							<SelectTrigger className='w-[150px]'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value='todas'>Todas</SelectItem>
								{lojas.map((l) => (
									<SelectItem key={l.codigo} value={l.codigo}>
										{l.codigo} · {l.nome}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Campo>
					<Campo rotulo='Venda nº'>
						<Input
							value={campos.numero}
							inputMode='numeric'
							type='search'
							autoComplete='off'
							placeholder='1234'
							onChange={(e) => setCampos({ ...campos, numero: e.target.value.replace(/\D/g, "") })}
							className='w-24 font-mono tabular-nums'
						/>
					</Campo>
					<Campo rotulo='Cliente'>
						<Input
							value={campos.cliente}
							type='search'
							autoComplete='off'
							placeholder='Nome ou CPF/CNPJ'
							onChange={(e) => setCampos({ ...campos, cliente: e.target.value })}
							className='w-56'
						/>
					</Campo>
					<Campo rotulo='Situação'>
						<Select value={campos.situacao} onValueChange={(v) => aplicar({ situacao: v as Filtro["situacao"] })}>
							<SelectTrigger className='w-[140px]'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{SITUACOES.map((s) => (
									<SelectItem key={s.id} value={s.id}>
										{s.rotulo}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Campo>
					<div className='flex gap-2'>
						<Button type='submit'>
							<Search className='size-4' /> Filtrar
						</Button>
						<Button type='button' variant='outline' onClick={() => setParams(new URLSearchParams())}>
							Limpar
						</Button>
					</div>
				</form>
				<div className='flex flex-wrap items-center gap-2 border-t px-4 py-3'>
					<span className='mr-1 text-xs text-muted-foreground'>Atalhos</span>
					{atalhos.map((a) => (
						<button
							key={a.rotulo}
							type='button'
							onClick={() => aplicar(a.mudanca)}
							className={cn(
								"rounded-full border px-3 py-1 text-xs transition-colors",
								a.ativo
									? "border-primary bg-primary text-primary-foreground"
									: "bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground",
							)}>
							{a.rotulo}
						</button>
					))}
				</div>
			</Card>

			<div className='overflow-hidden rounded-lg border bg-card shadow-xs'>
				<div className='overflow-x-auto'>
					<Table className={cn(consultando && "opacity-50")}>
						<TableHeader className='bg-muted'>
							<TableRow>
								<TableHead className='w-32'>Vencimento</TableHead>
								<TableHead className='w-24'>Venda</TableHead>
								<TableHead className='w-16'>Loja</TableHead>
								<TableHead>Cliente</TableHead>
								<TableHead className='w-20'>Parcela</TableHead>
								<TableHead className='w-28 text-right'>Valor</TableHead>
								<TableHead className='w-36'>Situação</TableHead>
								<TableHead className='w-20'>Boleto</TableHead>
								<TableHead className='w-36 text-right'>Baixa</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{recebiveis.length === 0 ? (
								<TableRow>
									<TableCell colSpan={9} className='py-14 text-center'>
										<Wallet className='mx-auto size-9 text-muted-foreground/40' />
										<p className='mt-2 text-sm text-muted-foreground'>
											{porPagamento ? "Nenhum boleto pago em" : "Nenhuma conta vencendo em"} {periodo}.
										</p>
										{foraDoPeriodo > 0 ? (
											<Button
												variant='outline'
												size='sm'
												className='mt-3'
												onClick={() => aplicar({ de: PRIMEIRO_DIA, ate: ULTIMO_DIA })}>
												{foraDoPeriodo} fora deste período — procurar em toda a carteira
											</Button>
										) : null}
									</TableCell>
								</TableRow>
							) : (
								recebiveis.map((r) => <Linha key={r.id} conta={r} hoje={hoje} pdv={pdv} />)
							)}
						</TableBody>
					</Table>
				</div>
				<div className='flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm text-muted-foreground'>
					<span>
						{total} {total === 1 ? "parcela" : "parcelas"}
					</span>
					{paginas > 1 ? (
						<div className='flex items-center gap-2'>
							<span className='mr-2 font-medium text-foreground'>
								Página {filtro.pagina} de {paginas}
							</span>
							<Button variant='outline' size='sm' disabled={filtro.pagina <= 1} onClick={() => irParaPagina(filtro.pagina - 1)}>
								Anterior
							</Button>
							<Button variant='outline' size='sm' disabled={filtro.pagina >= paginas} onClick={() => irParaPagina(filtro.pagina + 1)}>
								Próxima
							</Button>
						</div>
					) : null}
				</div>
			</div>
		</>
	);
}

function Campo({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
	return (
		<label className='flex flex-col gap-1.5'>
			<span className='text-xs font-medium text-muted-foreground'>{rotulo}</span>
			{children}
		</label>
	);
}

function Linha({ conta, hoje, pdv }: { conta: RecebivelPdv; hoje: string; pdv: string | null }) {
	const [baixando, setBaixando] = useState(false);
	const dia = diaDe(conta.vencimento);
	const aberto = emAberto(conta);
	const recebida = RECEBIDAS.includes(conta.situacao);
	const atraso = aberto ? diasEntre(dia, hoje) : 0;

	return (
		<>
			<TableRow className={cn(!aberto && !recebida && "opacity-60", conta.vendaCancelada && "bg-red-50/60 dark:bg-red-950/20")}>
				<TableCell>
					<span className={cn("block tabular-nums", atraso > 0 && "font-semibold text-red-600")}>{dataCurta(dia)}</span>
					{atraso > 0 ? (
						<span className='text-xs text-red-600'>{atraso === 1 ? "1 dia de atraso" : `${atraso} dias de atraso`}</span>
					) : aberto && atraso === 0 ? (
						<span className='text-xs text-muted-foreground'>vence hoje</span>
					) : null}
				</TableCell>
				<TableCell>
					{conta.origem === "antigo" ? (
						<>
							<Badge variant='secondary' className='text-[10px]'>
								sistema antigo
							</Badge>
							{conta.documento ? <span className='block font-mono text-xs tabular-nums'>{conta.documento}</span> : null}
						</>
					) : pdv ? (
						<a
							href={`${pdv}/admin/vendas?numero=${conta.vendaNumero}&loja=${conta.loja}&de=${PRIMEIRO_DIA}&ate=${hoje}`}
							target='_blank'
							rel='noreferrer'
							className='font-mono font-semibold tabular-nums underline-offset-4 hover:underline'>
							#{conta.vendaNumero}
						</a>
					) : (
						<span className='font-mono font-semibold'>#{conta.vendaNumero}</span>
					)}
					{conta.vendaEm ? <span className='block text-xs text-muted-foreground'>{dataCurta(diaDe(conta.vendaEm))}</span> : null}
				</TableCell>
				<TableCell>
					<Badge variant='outline' className='font-mono text-[10px]'>
						{conta.loja}
					</Badge>
				</TableCell>
				<TableCell className='max-w-[16rem]'>
					<span className='block truncate font-medium'>{conta.clienteNome ?? "—"}</span>
					{conta.clienteCpfCnpj ? (
						<span className='block font-mono text-xs text-muted-foreground tabular-nums'>{conta.clienteCpfCnpj}</span>
					) : null}
					{conta.vendaCancelada ? <span className='text-xs font-medium text-red-600'>venda cancelada</span> : null}
				</TableCell>
				<TableCell className='font-mono text-xs tabular-nums'>
					{conta.origem === "antigo" ? "—" : `${conta.parcela}/${conta.parcelas}`}
				</TableCell>
				<TableCell className='text-right font-medium tabular-nums'>{formatCurrencyBRL(conta.valor)}</TableCell>
				<TableCell>
					<Badge
						variant={recebida ? "default" : atraso > 0 ? "destructive" : "secondary"}
						className={cn("text-[10px]", recebida && "bg-emerald-600 hover:bg-emerald-600")}
						title={conta.situacao}>
						{ROTULOS[conta.situacao] ?? conta.situacao}
					</Badge>
					{conta.pagoEm ? (
						<span className='block text-xs text-muted-foreground tabular-nums'>em {dataCurta(diaDe(conta.pagoEm))}</span>
					) : null}
					{conta.pixNaChave && !aberto ? <span className='block text-xs text-muted-foreground'>pix na chave</span> : null}
				</TableCell>
				<TableCell>
					{aberto && conta.origem === "pdv" && pdv && conta.vendaId ? (
						<a
							href={`${pdv}/vendas/${conta.vendaId}/boleto.pdf?parcela=${conta.parcela}`}
							target='_blank'
							rel='noreferrer'
							title='Abre no PDV (precisa estar logado lá)'
							className='inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline'>
							<FileText className='size-3.5' /> abrir
						</a>
					) : (
						<span className='text-xs text-muted-foreground'>—</span>
					)}
				</TableCell>
				<TableCell className='text-right'>
					{aberto ? (
						<Button size='sm' variant={baixando ? "secondary" : "outline"} onClick={() => setBaixando((v) => !v)}>
							<HandCoins className='size-3.5' />
							Recebido
						</Button>
					) : null}
				</TableCell>
			</TableRow>
			{aberto && conta.pixNaChave ? (
				<TableRow className='bg-amber-50/70 hover:bg-amber-50/70 dark:bg-amber-950/20'>
					<TableCell colSpan={9}>
						<SugestaoPixNaChave id={conta.id} pix={conta.pixNaChave} />
					</TableCell>
				</TableRow>
			) : null}
			{baixando ? (
				<TableRow className='bg-muted/40 hover:bg-muted/40'>
					<TableCell colSpan={9}>
						<FormularioBaixa conta={conta} onFechar={() => setBaixando(false)} />
					</TableCell>
				</TableRow>
			) : null}
		</>
	);
}

type RespostaBaixa = { ok: true; baixa: string } | { ok: false; erro: string };

/** "Recebido na loja": o PDV cancela o boleto (ou tira o QR do ar) no Inter e marca como pago. */
function FormularioBaixa({ conta, onFechar }: { conta: RecebivelPdv; onFechar: () => void }) {
	const baixa = useFetcher<RespostaBaixa>();
	const enviando = baixa.state !== "idle";
	const resposta = baixa.state === "idle" ? baixa.data : undefined;
	const [forma, setForma] = useState("dinheiro");
	return (
		<baixa.Form method='post' className='flex flex-wrap items-center gap-2 text-sm'>
			<input type='hidden' name='intencao' value='baixar' />
			<input type='hidden' name='origem' value={conta.origem} />
			<input type='hidden' name='id' value={conta.id} />
			<input type='hidden' name='forma' value={forma} />
			<span className='text-muted-foreground'>
				Cliente pagou por fora: o {conta.origem === "pdv" ? "boleto/QR" : "boleto"} é cancelado no Inter para não ser pago de novo.
			</span>
			<Select value={forma} onValueChange={setForma}>
				<SelectTrigger size='sm' className='w-[120px]' aria-label='Como o cliente pagou'>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{FORMAS.map((f) => (
						<SelectItem key={f.id} value={f.id}>
							{f.rotulo}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Input
				name='valor'
				defaultValue={conta.valor.toFixed(2).replace(".", ",")}
				inputMode='decimal'
				aria-label='Valor recebido'
				className='h-8 w-28 text-right font-mono'
			/>
			<Button type='submit' size='sm' disabled={enviando}>
				{enviando ? "Baixando no Inter…" : "Confirmar baixa"}
			</Button>
			<Button type='button' size='sm' variant='ghost' onClick={onFechar}>
				Voltar
			</Button>
			{resposta ? (
				<span className={cn("w-full", resposta.ok ? "font-medium text-emerald-700" : "text-red-600")} role='status'>
					{resposta.ok ? resposta.baixa : resposta.erro}
				</span>
			) : null}
		</baixa.Form>
	);
}

/** Pix do mesmo valor feito direto na chave, achado pelo PDV só pelo nome: confirma aqui. */
function SugestaoPixNaChave({ id, pix }: { id: string; pix: NonNullable<RecebivelPdv["pixNaChave"]> }) {
	const baixa = useFetcher<RespostaBaixa>();
	const enviando = baixa.state !== "idle";
	const resposta = baixa.state === "idle" ? baixa.data : undefined;
	const em = new Date(pix.em);
	return (
		<baixa.Form method='post' className='flex flex-wrap items-center gap-2 text-sm'>
			<input type='hidden' name='intencao' value='baixarPixNaChave' />
			<input type='hidden' name='id' value={id} />
			<span>
				<strong>Possível pagamento:</strong> pix de {formatCurrencyBRL(pix.valor)}
				{pix.pagador ? ` de ${pix.pagador}` : ""} em {em.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} às{" "}
				{em.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}, direto na chave.
			</span>
			<Button type='submit' size='sm' disabled={enviando}>
				{enviando ? "Baixando no Inter…" : "Baixar com este pix"}
			</Button>
			{resposta ? (
				<span className={cn("w-full", resposta.ok ? "font-medium text-emerald-700" : "text-red-600")} role='status'>
					{resposta.ok ? resposta.baixa : resposta.erro}
				</span>
			) : null}
		</baixa.Form>
	);
}
