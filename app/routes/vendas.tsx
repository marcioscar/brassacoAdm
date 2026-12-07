import { useEffect, useState } from "react";
import { data, useFetcher, useNavigation, useSearchParams } from "react-router";
import { AlertCircle, Ban, Check, FileText, QrCode, Receipt, Search, ShoppingBag, TrendingUp, X } from "lucide-react";
import type { Route } from "./+types/vendas";
import { GradeKpis, Kpi, TituloPagina } from "~/components/pagina";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "~/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { formatCurrencyBRL } from "~/lib/formatters";
import { cn } from "~/lib/utils";
import { BaixaPeloPdv } from "~/components/baixa-pdv";
import { usuarioContexto } from "~/models/sessao.server";
import {
	baixarNoPdv,
	conferirPixNoPdv,
	consultarVendasPdv,
	type CobrancaVendaPdv,
	type ConsultaVendas,
	type VendaPdv,
} from "~/models/pdv.server";

export function meta() {
	return [{ title: "Vendas · BrasSaco Financeiro" }];
}

/**
 * Vendas da rede: a mesma tela de /admin/vendas do PDV, pela API do PDV (ver
 * `pdv.server.ts`). Consulta, documentos (boleto, cupom, QR), baixa de parcela e o
 * "achei no extrato" do Pix antecipado — não
 * vende nem cancela nada.
 */
export async function loader({ request }: Route.LoaderArgs) {
	const params = new URL(request.url).searchParams;
	try {
		return { consulta: await consultarVendasPdv(params), erro: null };
	} catch (e) {
		return { consulta: null, erro: e instanceof Error ? e.message : "Falha ao consultar o PDV" };
	}
}

export async function action({ request, context }: Route.ActionArgs) {
	const form = await request.formData();
	const usuario = context.get(usuarioContexto).nome;
	const intencao = form.get("intencao");
	try {
		// A baixa de uma parcela em aberto: a mesma de Contas a receber, feita pelo PDV.
		if (intencao === "baixar") {
			const campos: Record<string, string> = { intencao: "baixar", usuario };
			for (const k of ["origem", "id", "forma", "valor"]) {
				const v = form.get(k);
				if (typeof v === "string") campos[k] = v;
			}
			const r = await baixarNoPdv(campos);
			return r.ok ? { ok: true as const, baixa: r.baixa, erro: null } : data({ ok: false as const, erro: r.erro }, { status: 400 });
		}
		if (intencao !== "conferirPix") {
			return data({ ok: false as const, erro: "Ação desconhecida" }, { status: 400 });
		}
		const r = await conferirPixNoPdv(String(form.get("vendaId") ?? ""), usuario);
		return r.ok ? { ok: true as const, erro: null } : data({ ok: false as const, erro: r.erro }, { status: 400 });
	} catch (e) {
		return data({ ok: false as const, erro: e instanceof Error ? e.message : "Falha ao falar com o PDV" }, { status: 502 });
	}
}

type Filtro = ConsultaVendas["filtro"];

const PRIMEIRO_DIA = "2000-01-01";
const SITUACOES = [
	{ id: "todas", rotulo: "Todas" },
	{ id: "validas", rotulo: "Só válidas" },
	{ id: "canceladas", rotulo: "Só canceladas" },
	{ id: "canceladasComNota", rotulo: "Canceladas com nota válida" },
	{ id: "pixNaoConferido", rotulo: "Pix antecipado não conferido" },
] as const;
const TODAS = "_todas";

function hojeSP() {
	return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}
function somarDias(dia: string, n: number) {
	const [a, m, d] = dia.split("-").map(Number);
	return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}
const dataCurta = (dia: string) => dia.split("-").reverse().join("/");
const dataHora = (d: string) =>
	new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
const quantidade = (q: number) => q.toLocaleString("pt-BR", { maximumFractionDigits: 3 });

export default function Vendas({ loaderData }: Route.ComponentProps) {
	const { consulta, erro } = loaderData;
	return (
		<div className='mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4'>
			<TituloPagina titulo='Vendas' descricao='As vendas de todas as lojas no PDV: procure por dia, cliente, número ou valor.' />
			{consulta ? (
				<Lista consulta={consulta} />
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

function Lista({ consulta }: { consulta: ConsultaVendas }) {
	const { filtro, lojas, formas, vendas, total, foraDoPeriodo, paginas, resumo } = consulta;
	const [params, setParams] = useSearchParams();
	const consultando = useNavigation().state === "loading";
	const [campos, setCampos] = useState(filtro);
	useEffect(() => setCampos(filtro), [filtro]);
	const [aberta, setAberta] = useState<string | null>(null);
	const detalhe = vendas.find((v) => v.id === aberta) ?? null;
	const hoje = hojeSP();

	function aplicar(mudanca: Partial<Filtro>) {
		const p = { ...campos, ...mudanca };
		setCampos(p);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(p.de) || !/^\d{4}-\d{2}-\d{2}$/.test(p.ate) || p.ate < p.de) return;
		const novos = new URLSearchParams();
		novos.set("de", p.de);
		novos.set("ate", p.ate);
		if (p.loja !== "todas") novos.set("loja", p.loja);
		if (p.numero) novos.set("numero", p.numero);
		if (p.cliente) novos.set("cliente", p.cliente);
		if (p.valor) novos.set("valor", p.valor);
		if (p.forma) novos.set("forma", p.forma);
		if (p.situacao !== "todas") novos.set("situacao", p.situacao);
		if (p.nota) novos.set("nota", p.nota);
		setParams(novos);
		setAberta(null);
	}

	const periodo = filtro.de === filtro.ate ? dataCurta(filtro.de) : `${dataCurta(filtro.de)} a ${dataCurta(filtro.ate)}`;
	const atalhos: { rotulo: string; de: string; ate: string }[] = [
		{ rotulo: "Hoje", de: hoje, ate: hoje },
		{ rotulo: "Ontem", de: somarDias(hoje, -1), ate: somarDias(hoje, -1) },
		{ rotulo: "7 dias", de: somarDias(hoje, -6), ate: hoje },
		{ rotulo: "30 dias", de: somarDias(hoje, -29), ate: hoje },
		{ rotulo: "Tudo", de: PRIMEIRO_DIA, ate: hoje },
	];
	const irParaPagina = (n: number) => {
		const p = new URLSearchParams(params);
		if (n <= 1) p.delete("pagina");
		else p.set("pagina", String(n));
		setParams(p);
		setAberta(null);
	};

	return (
		<>
			<GradeKpis colunas={3}>
				<Kpi titulo='Faturamento' icone={TrendingUp} tom='azul' valor={formatCurrencyBRL(resumo.faturamento)} linha={<span>{periodo}</span>} />
				<Kpi
					titulo='Vendas'
					icone={ShoppingBag}
					tom='verde'
					valor={resumo.vendas.toLocaleString("pt-BR")}
					linha={
						<span>
							{resumo.vendas > 0 ? `ticket médio ${formatCurrencyBRL(resumo.faturamento / resumo.vendas)}` : "nenhuma venda"}
							{total !== resumo.vendas ? ` · ${total} na lista` : ""}
						</span>
					}
				/>
				<Kpi
					titulo='Canceladas'
					icone={Ban}
					tom={resumo.canceladas > 0 ? "vermelho" : "cinza"}
					valor={resumo.canceladas.toLocaleString("pt-BR")}
					valorClasse={resumo.canceladas > 0 ? "text-red-600" : ""}
					linha={<span>fora do faturamento</span>}
				/>
			</GradeKpis>

			<Card className='gap-0 py-0 shadow-xs'>
				<form
					className='flex flex-wrap items-end gap-3 p-4'
					onSubmit={(e) => {
						e.preventDefault();
						aplicar({});
					}}>
					<Campo rotulo='De'>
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
							className='w-52'
						/>
					</Campo>
					<Campo rotulo='Valor exato'>
						<Input
							value={campos.valor}
							type='search'
							inputMode='decimal'
							autoComplete='off'
							placeholder='127,50'
							onChange={(e) => setCampos({ ...campos, valor: e.target.value })}
							className='w-28 text-right font-mono tabular-nums'
						/>
					</Campo>
					<Campo rotulo='Forma'>
						<Select value={campos.forma || TODAS} onValueChange={(v) => aplicar({ forma: v === TODAS ? "" : v })}>
							<SelectTrigger className='w-[130px]'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={TODAS}>Todas</SelectItem>
								{formas.map((f) => (
									<SelectItem key={f.id} value={f.id}>
										{f.rotulo}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Campo>
					<Campo rotulo='Situação'>
						<Select value={campos.situacao} onValueChange={(v) => aplicar({ situacao: v as Filtro["situacao"] })}>
							<SelectTrigger className='w-[200px]'>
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
					<Campo rotulo='Nota fiscal'>
						<Select value={campos.nota || TODAS} onValueChange={(v) => aplicar({ nota: (v === TODAS ? "" : v) as Filtro["nota"] })}>
							<SelectTrigger className='w-[130px]'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={TODAS}>Todas</SelectItem>
								<SelectItem value='sem'>Sem nota</SelectItem>
								<SelectItem value='com'>Com nota</SelectItem>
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
					{atalhos.map((a) => {
						const ativo = filtro.de === a.de && filtro.ate === a.ate;
						return (
							<button
								key={a.rotulo}
								type='button'
								onClick={() => aplicar({ de: a.de, ate: a.ate })}
								className={cn(
									"rounded-full border px-3 py-1 text-xs transition-colors",
									ativo
										? "border-primary bg-primary text-primary-foreground"
										: "bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground",
								)}>
								{a.rotulo}
							</button>
						);
					})}
				</div>
			</Card>

			<div className={cn("grid gap-4", detalhe && "lg:grid-cols-[minmax(0,1fr)_22rem]")}>
				<div className='min-w-0 overflow-hidden rounded-lg border bg-card shadow-xs'>
					<div className='overflow-x-auto'>
						<Table className={cn(consultando && "opacity-50")}>
							<TableHeader className='bg-muted'>
								<TableRow>
									<TableHead className='w-20'>Venda</TableHead>
									<TableHead className='w-16'>Loja</TableHead>
									<TableHead className='w-32'>Quando</TableHead>
									<TableHead>Cliente</TableHead>
									<TableHead>Itens</TableHead>
									<TableHead className='w-24'>Forma</TableHead>
									<TableHead className='w-28 text-right'>Total</TableHead>
									<TableHead className='w-36'>Pagamento</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{vendas.length === 0 ? (
									<TableRow>
										<TableCell colSpan={8} className='py-14 text-center'>
											<Receipt className='mx-auto size-9 text-muted-foreground/40' />
											<p className='mt-2 text-sm text-muted-foreground'>Nenhuma venda em {periodo}.</p>
											{foraDoPeriodo > 0 ? (
												<Button variant='outline' size='sm' className='mt-3' onClick={() => aplicar({ de: PRIMEIRO_DIA, ate: hoje })}>
													{foraDoPeriodo} fora deste período — procurar em todo o histórico
												</Button>
											) : null}
										</TableCell>
									</TableRow>
								) : (
									vendas.map((v) => {
										const cancelada = Boolean(v.canceladaEm);
										const selecionada = v.id === aberta;
										return (
											<TableRow
												key={v.id}
												onClick={() => setAberta(selecionada ? null : v.id)}
												data-state={selecionada ? "selected" : undefined}
												className={cn(
													"cursor-pointer",
													selecionada && "shadow-[inset_3px_0_0_var(--primary)]",
													cancelada && "opacity-60",
												)}>
												<TableCell className='font-mono font-semibold tabular-nums'>#{v.numero}</TableCell>
												<TableCell>
													<Badge variant='outline' className='font-mono text-[10px]'>
														{v.loja}
													</Badge>
												</TableCell>
												<TableCell className='text-xs whitespace-nowrap text-muted-foreground tabular-nums'>{dataHora(v.criadaEm)}</TableCell>
												<TableCell className='max-w-[14rem]'>
													<span className={cn("block truncate", !v.clienteNome && "text-muted-foreground")}>
														{v.clienteNome ?? "Consumidor final"}
													</span>
												</TableCell>
												<TableCell>
													<Itens itens={v.itens} />
												</TableCell>
												<TableCell className='text-xs'>{v.rotuloPagamento}</TableCell>
												<TableCell className={cn("text-right font-medium tabular-nums", cancelada && "line-through")}>
													{formatCurrencyBRL(v.total)}
												</TableCell>
												<TableCell>
													<Pagamento venda={v} />
												</TableCell>
											</TableRow>
										);
									})
								)}
							</TableBody>
						</Table>
					</div>
					<div className='flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm text-muted-foreground'>
						<span>
							{total} {total === 1 ? "venda" : "vendas"} · clique numa linha para ver o detalhe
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

				{detalhe ? (
					<Detalhe
						venda={detalhe}
						loja={lojas.find((l) => l.codigo === detalhe.loja)?.nome ?? detalhe.loja}
						onFechar={() => setAberta(null)}
					/>
				) : null}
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

function Itens({ itens }: { itens: VendaPdv["itens"] }) {
	const restantes = itens.length - 3;
	return (
		<div className='max-w-[24rem] text-xs text-muted-foreground'>
			{itens.slice(0, 3).map((item, i) => (
				<div key={i} className='flex gap-1.5'>
					<span className='shrink-0 tabular-nums'>{quantidade(item.quantidade)}×</span>
					<span className='truncate'>{item.descricao}</span>
				</div>
			))}
			{restantes > 0 ? (
				<div className='font-medium'>
					+ {restantes} {restantes === 1 ? "produto" : "produtos"}
				</div>
			) : null}
		</div>
	);
}

const ROTULO_DO_PIX: Record<string, string> = {
	A_RECEBER: "Pix a receber",
	ATRASADO: "Pix atrasado",
	RECEBIDO: "Pix pago",
	PAGO_NA_LOJA: "Pago na loja",
	EM_PROCESSAMENTO: "Emitindo Pix",
	CANCELADO: "Pix cancelado",
	EXPIRADO: "Pix expirado",
};
const VERDE = "border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300";
const AMBAR = "border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300";
const VERMELHO = "border-red-300 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300";

/** Pagamento confirmado pelo banco x só declarado no caixa (como no PDV). */
function Pagamento({ venda }: { venda: VendaPdv }) {
	if (venda.forma === "antecipado" || venda.valorPixAntecipado > 0) {
		return venda.pixConferidoEm ? (
			<Badge variant='outline' className={cn("text-[10px]", VERDE)} title={`Conferido por ${venda.pixConferidoPor ?? "?"}`}>
				Pix conferido
			</Badge>
		) : (
			<Badge variant='outline' className={cn("text-[10px]", AMBAR)}>
				Pix não conferido
			</Badge>
		);
	}
	if (venda.forma === "pix" || (venda.forma === "misto" && venda.pixTxid)) {
		return venda.pixPagoEm ? (
			<span className='flex items-center gap-1.5'>
				<Badge variant='outline' className={cn("text-[10px]", VERDE)}>
					pago
				</Badge>
				<span className='text-xs text-muted-foreground tabular-nums'>
					{new Date(venda.pixPagoEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}
				</span>
			</span>
		) : (
			<span className='text-xs text-muted-foreground' title='Registrada como Pix sem confirmação do banco'>
				não confirmado
			</span>
		);
	}
	if (!venda.geraCobranca) return <span className='text-xs text-muted-foreground'>—</span>;
	return <SituacaoCobrancas cobrancas={venda.cobrancas} forma={venda.forma} />;
}

function SituacaoCobrancas({ cobrancas, forma }: { cobrancas: CobrancaVendaPdv[]; forma: string }) {
	if (cobrancas.length === 0) {
		return <span className='text-xs text-red-600'>{forma === "entrega" ? "sem Pix" : "sem boleto"}</span>;
	}
	if (cobrancas.length === 1 && cobrancas[0].tipo === "pix") {
		const c = cobrancas[0];
		const pago = c.situacao === "RECEBIDO" || c.situacao === "PAGO_NA_LOJA";
		const ruim = ["ATRASADO", "CANCELADO", "EXPIRADO"].includes(c.situacao);
		return (
			<Badge variant='outline' className={cn("text-[10px]", pago ? VERDE : ruim ? VERMELHO : AMBAR)}>
				{ROTULO_DO_PIX[c.situacao] ?? c.situacao}
			</Badge>
		);
	}
	const recebidas = cobrancas.filter((c) => c.situacao === "RECEBIDO" || c.situacao === "PAGO_NA_LOJA").length;
	const situacoes = new Set(cobrancas.map((c) => c.situacao));
	const comum = situacoes.size === 1 ? cobrancas[0].situacao : "PARCIAL";
	return (
		<span className='flex items-center gap-1.5'>
			<Badge
				variant='outline'
				className={cn(
					"font-mono text-[10px]",
					recebidas === cobrancas.length ? VERDE : comum === "CANCELADO" || comum === "EXPIRADO" || comum === "ATRASADO" ? VERMELHO : "",
				)}>
				{comum}
			</Badge>
			{cobrancas.length > 1 ? (
				<span className='text-xs text-muted-foreground tabular-nums'>
					{recebidas}/{cobrancas.length} pagas
				</span>
			) : null}
		</span>
	);
}

function Detalhe({ venda, loja, onFechar }: { venda: VendaPdv; loja: string; onFechar: () => void }) {
	return (
		<Card className='h-fit gap-0 py-0 shadow-xs lg:sticky lg:top-20'>
			<div className='flex items-start justify-between gap-2 border-b p-4'>
				<div>
					<h2 className='font-mono text-lg font-semibold'>#{venda.numero}</h2>
					<p className='text-xs text-muted-foreground'>
						{loja} · {dataHora(venda.criadaEm)}
					</p>
				</div>
				<Button size='icon' variant='ghost' className='size-8' onClick={onFechar} aria-label='Fechar detalhe'>
					<X className='size-4' />
				</Button>
			</div>
			<div className='flex flex-col gap-4 p-4 text-sm'>
				{venda.canceladaEm ? (
					<p className='rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/30'>
						Cancelada em {dataHora(venda.canceladaEm)}
						{venda.canceladaPor ? ` por ${venda.canceladaPor}` : ""} — os itens voltaram para o estoque.
						{venda.notaMantidaNoCancelamento ? (
							<>
								{" "}
								<b>A nota fiscal continua válida na SEFAZ.</b> {venda.notaMantidaNoCancelamento}
							</>
						) : null}
					</p>
				) : null}

				<dl className='space-y-1 text-xs'>
					{venda.vendedorNome ? <Linha rotulo='Vendedor' valor={venda.vendedorNome} /> : null}
					<Linha rotulo='Operador' valor={venda.operador} />
					<Linha rotulo='Caixa' valor={venda.caixa} />
					<Linha rotulo='Cliente' valor={venda.clienteNome ?? "Consumidor final"} detalhe={venda.clienteCpfCnpj ?? undefined} />
					<Linha rotulo='Forma' valor={venda.condicaoRotulo ? `${venda.rotuloPagamento} · ${venda.condicaoRotulo}` : venda.rotuloPagamento} />
				</dl>

				{venda.valorPixAntecipado > 0 ? <ConferenciaDoPix venda={venda} /> : null}

				<div>
					<h3 className='text-xs font-medium text-muted-foreground'>
						{venda.itens.length} {venda.itens.length === 1 ? "item" : "itens"}
					</h3>
					<ul className='mt-2 space-y-1.5'>
						{venda.itens.map((item, i) => (
							<li key={i} className='flex items-baseline justify-between gap-2 text-xs'>
								<span className='min-w-0'>
									<span className='font-mono text-muted-foreground'>{item.codigo}</span> <span className='break-words'>{item.descricao}</span>
									<span className='block text-muted-foreground tabular-nums'>
										{quantidade(item.quantidade)} {item.unidade} × {formatCurrencyBRL(item.preco)}
									</span>
								</span>
								<span className='shrink-0 tabular-nums'>{formatCurrencyBRL(item.subtotal)}</span>
							</li>
						))}
					</ul>
				</div>

				<div>
					<dl className='space-y-1 border-t pt-3 text-xs'>
						<Linha rotulo='Subtotal' valor={formatCurrencyBRL(venda.subtotal)} />
						{venda.desconto > 0 ? <Linha rotulo='Desconto' valor={`− ${formatCurrencyBRL(venda.desconto)}`} /> : null}
						{venda.acrescimo ? <Linha rotulo='Acréscimo do prazo' valor={`+ ${formatCurrencyBRL(venda.acrescimo)}`} /> : null}
						{venda.recebido !== null ? (
							<>
								<Linha rotulo='Recebido' valor={formatCurrencyBRL(venda.recebido)} />
								<Linha rotulo='Troco' valor={formatCurrencyBRL(venda.troco ?? 0)} />
							</>
						) : null}
					</dl>
					<div className='mt-2 flex items-baseline justify-between border-t pt-2'>
						<span className='text-xs font-medium text-muted-foreground'>Total</span>
						<span className='text-lg font-semibold tabular-nums'>{formatCurrencyBRL(venda.total)}</span>
					</div>
				</div>

				{venda.cobrancas.length > 0 ? (
					<div>
						<h3 className='text-xs font-medium text-muted-foreground'>
							{venda.cobrancas.length === 1 ? (venda.cobrancas[0].tipo === "pix" ? "Pix na entrega" : "Boleto") : `${venda.cobrancas.length} parcelas`}
						</h3>
						<ul className='mt-2 divide-y'>
							{venda.cobrancas.map((c) => (
								<Parcela key={c.parcela} vendaId={venda.id} cobranca={c} />
							))}
						</ul>
					</div>
				) : null}

				<div className='flex gap-2'>
					<Button variant='outline' asChild className='flex-1'>
						<a href={`/vendas/${venda.id}/documento?tipo=cupom&via=2`} target='_blank' rel='noreferrer'>
							<Receipt className='size-4' /> Cupom
						</a>
					</Button>
					{venda.cobrancas.some((c) => c.tipo === "pix") ? (
						<Button variant='outline' asChild className='flex-1'>
							<a href={`/vendas/${venda.id}/documento?tipo=pix`} target='_blank' rel='noreferrer'>
								<QrCode className='size-4' /> QR do Pix
							</a>
						</Button>
					) : null}
				</div>
			</div>
		</Card>
	);
}

/** Uma parcela (boleto ou Pix na entrega): abrir o documento e, se em aberto, dar baixa. */
function Parcela({ vendaId, cobranca: c }: { vendaId: string; cobranca: CobrancaVendaPdv }) {
	const [baixando, setBaixando] = useState(false);
	const [baixada, setBaixada] = useState<string | null>(null);
	const pix = c.tipo === "pix";
	const vencimento = new Date(c.vencimento).toLocaleDateString("pt-BR", { timeZone: "UTC" });
	return (
		<li className='py-2 text-xs'>
			<div className='flex items-center justify-between gap-2'>
				<a
					href={`/vendas/${vendaId}/documento?tipo=${pix ? "pix" : "boleto"}&parcela=${c.parcela}`}
					target='_blank'
					rel='noreferrer'
					title={pix ? "Abrir o QR do Pix" : "Abrir o boleto (PDF)"}
					className='flex items-center gap-1.5 underline-offset-4 hover:underline'>
					{pix ? <QrCode className='size-3.5 shrink-0' /> : <FileText className='size-3.5 shrink-0' />}
					{c.parcela}/{c.parcelas} · {vencimento}
				</a>
				<span className='flex items-center gap-1.5'>
					<span className='tabular-nums'>{formatCurrencyBRL(c.valor)}</span>
					<Badge variant='secondary' className='font-mono text-[10px]'>
						{c.situacao}
					</Badge>
				</span>
			</div>
			{baixada ? (
				<p className='mt-1.5 flex items-center gap-1 text-emerald-700'>
					<Check className='size-3.5' /> {baixada}
				</p>
			) : c.emAberto ? (
				baixando ? (
					<div className='mt-2 rounded-md border bg-muted/30 p-2'>
						<BaixaPeloPdv
							boleto={{ origem: "pdv", id: c.id, valor: c.valor }}
							onFechar={() => setBaixando(false)}
							onBaixado={(m) => {
								setBaixada(m);
								setBaixando(false);
							}}
						/>
					</div>
				) : (
					<Button size='sm' variant='outline' className='mt-1.5 h-7 text-xs' onClick={() => setBaixando(true)}>
						Recebido
					</Button>
				)
			) : null}
		</li>
	);
}

/** O Pix antecipado foi só declarado no caixa: o escritório acha no extrato e marca. */
function ConferenciaDoPix({ venda }: { venda: VendaPdv }) {
	const fetcher = useFetcher<typeof action>();
	const enviando = fetcher.state !== "idle";
	const erro = fetcher.data && !fetcher.data.ok ? fetcher.data.erro : null;
	return (
		<div className={cn("rounded-lg border p-3 text-xs", venda.pixConferidoEm ? "bg-muted/30" : "border-amber-300 bg-amber-50/60 dark:bg-amber-950/20")}>
			<div className='font-medium text-muted-foreground'>Pix antecipado</div>
			<div className='mt-1'>
				Pago por <b>{venda.pixPagador ?? "—"}</b> · {formatCurrencyBRL(venda.valorPixAntecipado)}
			</div>
			{venda.pixConferidoEm ? (
				<div className='mt-1 text-muted-foreground'>
					Conferido no extrato por {venda.pixConferidoPor ?? "?"} em {dataHora(venda.pixConferidoEm)}
				</div>
			) : venda.canceladaEm ? null : (
				<fetcher.Form method='post' className='mt-2'>
					<input type='hidden' name='intencao' value='conferirPix' />
					<input type='hidden' name='vendaId' value={venda.id} />
					<Button type='submit' size='sm' disabled={enviando} className='w-full'>
						{enviando ? "Marcando…" : "Achei no extrato — marcar como conferido"}
					</Button>
					{erro ? <p className='mt-1.5 text-red-600'>{erro}</p> : null}
				</fetcher.Form>
			)}
		</div>
	);
}

function Linha({ rotulo, valor, detalhe }: { rotulo: string; valor: string; detalhe?: string }) {
	return (
		<div className='flex items-baseline justify-between gap-3'>
			<dt className='shrink-0 text-muted-foreground'>{rotulo}</dt>
			<dd className='min-w-0 truncate text-right'>
				{valor}
				{detalhe ? <span className='block font-mono text-[11px] text-muted-foreground'>{detalhe}</span> : null}
			</dd>
		</div>
	);
}
