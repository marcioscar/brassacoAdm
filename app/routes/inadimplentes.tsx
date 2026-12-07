import { useState } from "react";
import { data, useFetcher, useSearchParams } from "react-router";
import {
	AlertCircle,
	CalendarX,
	ChevronDown,
	ChevronRight,
	CircleCheck,
	Clock,
	HandCoins,
	Printer,
	RefreshCw,
	TriangleAlert,
} from "lucide-react";
import type { Route } from "./+types/inadimplentes";
import { BaixaPeloPdv } from "~/components/baixa-pdv";
import { GradeKpis, Kpi, TituloPagina } from "~/components/pagina";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { formatCurrencyBRL } from "~/lib/formatters";
import { cn } from "~/lib/utils";
import {
	acaoInadimplentesPdv,
	consultarInadimplentesPdv,
	urlDoPdv,
	type ConsultaInadimplentes,
	type Devedor,
	type ResultadoDaBusca,
} from "~/models/pdv.server";
import { usuarioContexto } from "~/models/sessao.server";

export function meta() {
	return [{ title: "Inadimplentes · BrasSaco Financeiro" }];
}

/**
 * Inadimplentes: a mesma tela de /admin/inadimplentes do PDV, pela API do PDV
 * (ver `pdv.server.ts`). Quem deve, por CPF/CNPJ (filiais juntas), somando os
 * boletos do PDV e os do sistema antigo. A baixa e o "Atualizar do Inter" são
 * feitos pelo PDV.
 */
export async function loader({ request }: Route.LoaderArgs) {
	const loja = new URL(request.url).searchParams.get("loja") || null;
	try {
		return { consulta: await consultarInadimplentesPdv(loja), erro: null, pdv: urlDoPdv() };
	} catch (e) {
		return { consulta: null, erro: e instanceof Error ? e.message : "Falha ao consultar o PDV", pdv: urlDoPdv() };
	}
}

export async function action({ request, context }: Route.ActionArgs) {
	const form = await request.formData();
	const intencao = String(form.get("intencao") ?? "");
	const campos: Record<string, string> = { intencao, usuario: context.get(usuarioContexto).nome };
	for (const k of ["origem", "id", "forma", "valor"]) {
		const v = form.get(k);
		if (typeof v === "string") campos[k] = v;
	}
	if (intencao !== "baixar" && intencao !== "buscar") {
		return data({ ok: false as const, erro: "Ação desconhecida" }, { status: 400 });
	}
	try {
		const r = await acaoInadimplentesPdv(campos);
		if (!r.ok) return data({ ok: false as const, erro: r.erro }, { status: 400 });
		return intencao === "buscar"
			? { ok: true as const, busca: r.busca as ResultadoDaBusca }
			: { ok: true as const, baixa: r.baixa ?? "Baixado" };
	} catch (e) {
		return data({ ok: false as const, erro: e instanceof Error ? e.message : "Falha ao falar com o PDV" }, { status: 502 });
	}
}

const EXPIRADO_CONTA_DESDE = "01/01/2025";
const ROTULOS: Record<string, string> = {
	A_RECEBER: "A receber",
	EM_PROCESSAMENTO: "Emitindo",
	ATRASADO: "Atrasado",
	EXPIRADO: "Expirado",
	PROTESTO: "Em protesto",
};

const dataCurta = (d: string) => new Date(d).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

function formatarDocumento(doc: string | null) {
	const d = (doc ?? "").replace(/\D/g, "");
	if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
	if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
	return doc ?? "";
}

export default function Inadimplentes({ loaderData }: Route.ComponentProps) {
	const { consulta, erro, pdv } = loaderData;
	return (
		<div className='mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4'>
			{consulta ? (
				<Painel consulta={consulta} pdv={pdv} />
			) : (
				<>
					<TituloPagina titulo='Inadimplentes' descricao='Quem está devendo: boletos do PDV e do sistema antigo, no Inter.' />
					<Card className='border-amber-300/70 shadow-xs'>
						<CardContent className='flex items-start gap-3 text-sm'>
							<AlertCircle className='mt-0.5 size-5 shrink-0 text-amber-600' />
							<div>
								<p className='font-medium'>Não deu para consultar o PDV</p>
								<p className='text-muted-foreground'>{erro}</p>
							</div>
						</CardContent>
					</Card>
				</>
			)}
		</div>
	);
}

function Painel({ consulta, pdv }: { consulta: ConsultaInadimplentes; pdv: string | null }) {
	const { devedores, expirados, resumo, pagamentos, loja, lojas } = consulta;
	const [, setParams] = useSearchParams();
	const busca = useFetcher<{ ok: true; busca: ResultadoDaBusca } | { ok: false; erro: string }>();
	const buscando = busca.state !== "idle";
	const [baixado, setBaixado] = useState<string | null>(null);

	const vencido = resumo.vencido.pdv.valor + resumo.vencido.antigo.valor;
	const expirado = resumo.expirado.pdv.valor + resumo.expirado.antigo.valor;
	const aVencer = resumo.aVencer.pdv.valor + resumo.aVencer.antigo.valor;
	const recebido = resumo.recebido30.pdv.valor + resumo.recebido30.antigo.valor;

	return (
		<>
			<div className='flex flex-wrap items-end justify-between gap-4'>
				<TituloPagina titulo='Inadimplentes' descricao='Quem está devendo: boletos do PDV e do sistema antigo, no Inter.' />
				<div className='flex flex-wrap items-center gap-2'>
					<div className='inline-flex rounded-md border bg-background p-0.5'>
						{["", ...lojas].map((codigo) => (
							<button
								key={codigo || "todas"}
								type='button'
								onClick={() => setParams(codigo ? { loja: codigo } : {}, { preventScrollReset: true })}
								className={cn(
									"rounded-sm px-2.5 py-1 text-sm transition-colors",
									(loja ?? "") === codigo
										? "bg-accent font-medium text-accent-foreground"
										: "text-muted-foreground hover:text-foreground",
								)}>
								{codigo || "Todas"}
							</button>
						))}
					</div>
					{pdv ? (
						<Button variant='outline' asChild>
							<a
								href={`${pdv}/admin/inadimplentes/impressao${loja ? `?loja=${loja}` : ""}`}
								target='_blank'
								rel='noreferrer'
								title='Abre a folha no PDV (precisa estar logado lá)'>
								<Printer className='size-4' />
								Imprimir no PDV
							</a>
						</Button>
					) : null}
					<busca.Form method='post'>
						<input type='hidden' name='intencao' value='buscar' />
						<Button type='submit' disabled={buscando}>
							<RefreshCw className={cn("size-4", buscando && "animate-spin")} />
							{buscando ? "Buscando no Inter…" : "Atualizar do Inter"}
						</Button>
					</busca.Form>
				</div>
			</div>
			<p className='-mt-2 text-xs text-muted-foreground'>
				{resumo.ultimaBusca
					? `Boletos do sistema antigo conferidos no Inter em ${new Date(resumo.ultimaBusca).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}.`
					: "Boletos do sistema antigo ainda não trazidos do Inter."}{" "}
				Os do PDV se atualizam sozinhos pelo aviso do Inter.
			</p>

			{busca.data && busca.state === "idle" ? (
				<div
					role='status'
					className={cn(
						"rounded-lg border px-4 py-3 text-sm",
						busca.data.ok ? "bg-card" : "border-red-200 bg-red-50 text-red-700 dark:bg-red-950/30",
					)}>
					{busca.data.ok
						? busca.data.busca.contas.length
							? busca.data.busca.contas.map((c) => (
									<span key={c.conta} className='mr-5 inline-block'>
										<b>{c.conta}</b>:{" "}
										{c.erro ? (
											<span className='text-red-600'>{c.erro}</span>
										) : (
											`${c.trazidos} boletos · ${c.novos} novos · ${c.atualizados} mudaram de situação`
										)}
									</span>
								))
							: "Nenhuma conta do Inter configurada no PDV."
						: busca.data.erro}
				</div>
			) : null}
			{baixado ? (
				<div role='status' className='flex items-center gap-2 rounded-lg border bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300'>
					<CircleCheck className='size-4' /> {baixado}
				</div>
			) : null}

			<GradeKpis>
				<Kpi
					titulo='Vencido'
					icone={TriangleAlert}
					tom={vencido > 0 ? "vermelho" : "cinza"}
					valor={formatCurrencyBRL(vencido)}
					valorClasse={vencido > 0 ? "text-red-600" : ""}
					linha={
						<span>
							PDV {formatCurrencyBRL(resumo.vencido.pdv.valor)} · antigo {formatCurrencyBRL(resumo.vencido.antigo.valor)} ·{" "}
							{devedores.length} {devedores.length === 1 ? "devedor" : "devedores"}
						</span>
					}
				/>
				<Kpi
					titulo='Expirado no Inter'
					icone={CalendarX}
					tom='ambar'
					valor={formatCurrencyBRL(expirado)}
					linha={
						<span>
							desde {EXPIRADO_CONTA_DESDE} · {expirados.length} {expirados.length === 1 ? "devedor" : "devedores"} · não aceita
							mais pagamento
						</span>
					}
				/>
				<Kpi
					titulo='A vencer'
					icone={Clock}
					tom='azul'
					valor={formatCurrencyBRL(aVencer)}
					linha={<span>{resumo.aVencer.pdv.quantidade + resumo.aVencer.antigo.quantidade} boletos em aberto</span>}
				/>
				<Kpi
					titulo='Recebido em 30 dias'
					icone={CircleCheck}
					tom='verde'
					valor={formatCurrencyBRL(recebido)}
					linha={<span>{resumo.recebido30.pdv.quantidade + resumo.recebido30.antigo.quantidade} boletos pagos</span>}
				/>
			</GradeKpis>

			<Devedores
				titulo='Quem está devendo'
				descricao='Do maior para o menor. Clique no cliente para ver os boletos e dar baixa.'
				devedores={devedores}
				onBaixado={setBaixado}
				vazio={
					"Nenhum boleto vencido em aberto." +
					(!resumo.ultimaBusca ? " Os do sistema antigo ainda não foram trazidos — use Atualizar do Inter." : "")
				}
			/>

			{expirados.length > 0 ? (
				<Devedores
					titulo='Expirados no Inter'
					descricao={`Vencidos desde ${EXPIRADO_CONTA_DESDE} que passaram do prazo do banco sem pagamento: o boleto não aceita mais pagamento. A dívida continua e trava a venda a prazo; a cobrança é por Pix ou boleto novo. Se o cliente já pagou por fora, dê a baixa.`}
					devedores={expirados}
					onBaixado={setBaixado}
					vazio=''
				/>
			) : null}

			<Card className='shadow-xs'>
				<CardHeader>
					<CardTitle>Últimos pagamentos</CardTitle>
					<CardDescription>Boletos do PDV e do sistema antigo que entraram por último</CardDescription>
				</CardHeader>
				<CardContent>
					{pagamentos.length === 0 ? (
						<p className='text-sm text-muted-foreground'>Nenhum boleto pago ainda.</p>
					) : (
						<div className='overflow-hidden rounded-lg border'>
							<Table>
								<TableHeader className='bg-muted'>
									<TableRow>
										<TableHead className='w-28'>Data</TableHead>
										<TableHead>Cliente</TableHead>
										<TableHead className='w-32'>Origem</TableHead>
										<TableHead className='w-32 text-right'>Valor</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{pagamentos.map((p, i) => (
										<TableRow key={i}>
											<TableCell className='text-muted-foreground tabular-nums'>{dataCurta(p.quando)}</TableCell>
											<TableCell>
												<span className='font-medium'>{p.nome}</span>
												<span className='ml-2 text-xs text-muted-foreground'>{p.referencia}</span>
											</TableCell>
											<TableCell>
												<Badge variant={p.origem === "antigo" ? "secondary" : "outline"} className='text-[10px]'>
													{p.origem === "antigo" ? "sistema antigo" : "PDV"}
												</Badge>
											</TableCell>
											<TableCell className='text-right font-medium tabular-nums'>{formatCurrencyBRL(p.valor)}</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					)}
				</CardContent>
			</Card>

			<p className='text-xs leading-relaxed text-muted-foreground'>
				O devedor é agrupado pelo CPF/CNPJ do pagador (filiais de uma empresa juntas), então o mesmo cliente com boleto no PDV
				e no sistema antigo aparece uma vez só. Boleto vencido trava a venda a prazo no caixa até o gerente liberar.
			</p>
		</>
	);
}

function Devedores({
	titulo,
	descricao,
	devedores,
	vazio,
	onBaixado,
}: {
	titulo: string;
	descricao: string;
	devedores: Devedor[];
	vazio: string;
	onBaixado: (mensagem: string) => void;
}) {
	const [aberto, setAberto] = useState<string | null>(null);
	const [baixando, setBaixando] = useState<string | null>(null);
	const total = devedores.reduce((s, d) => s + d.total, 0);

	return (
		<Card className='gap-4 shadow-xs'>
			<CardHeader>
				<CardTitle>{titulo}</CardTitle>
				<CardDescription>{descricao}</CardDescription>
				{devedores.length ? (
					<CardAction>
						<Badge variant='outline' className='text-sm font-semibold tabular-nums'>
							{formatCurrencyBRL(total)}
						</Badge>
					</CardAction>
				) : null}
			</CardHeader>
			<CardContent>
				{devedores.length === 0 ? (
					<p className='flex items-center gap-2 text-sm text-muted-foreground'>
						<CircleCheck className='size-4 text-emerald-600' /> {vazio}
					</p>
				) : (
					<div className='overflow-hidden rounded-lg border'>
						<div className='overflow-x-auto'>
							<Table>
								<TableHeader className='bg-muted'>
									<TableRow>
										<TableHead className='w-8' />
										<TableHead>Cliente</TableHead>
										<TableHead>Contato</TableHead>
										<TableHead className='w-36'>Situação</TableHead>
										<TableHead className='w-20 text-right'>Boletos</TableHead>
										<TableHead className='w-24 text-right'>Atraso</TableHead>
										<TableHead className='w-32 text-right'>Devendo</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{devedores.map((d) => {
										const chave = d.documento ?? d.nome;
										const expandido = aberto === chave;
										return [
											<TableRow key={chave} className='cursor-pointer' onClick={() => setAberto(expandido ? null : chave)}>
												<TableCell className='text-muted-foreground'>
													{expandido ? <ChevronDown className='size-4' /> : <ChevronRight className='size-4' />}
												</TableCell>
												<TableCell>
													<span className='font-medium'>{d.nome}</span>
													{d.nomeFantasia ? <span className='ml-2 text-xs text-muted-foreground'>{d.nomeFantasia}</span> : null}
													<span className='block font-mono text-xs text-muted-foreground'>
														{d.documento ? formatarDocumento(d.documento) : "sem documento"}
														{d.documentos.length > 1 ? ` · ${d.documentos.length} filiais` : null}
													</span>
												</TableCell>
												<TableCell className='text-xs text-muted-foreground'>
													{d.telefone ?? "—"}
													{d.contato ? <span className='block'>{d.contato}</span> : null}
												</TableCell>
												<TableCell>
													<div className='flex flex-wrap gap-1'>
														{[...new Set(d.boletos.map((b) => b.situacao))].map((s) => (
															<Badge key={s} variant='destructive' className='text-[10px]' title={s}>
																{ROTULOS[s] ?? s}
															</Badge>
														))}
													</div>
												</TableCell>
												<TableCell className='text-right text-muted-foreground tabular-nums'>{d.boletos.length}</TableCell>
												<TableCell
													className={cn(
														"text-right tabular-nums",
														d.diasAtraso > 30 ? "font-semibold text-red-600" : "text-muted-foreground",
													)}>
													{d.diasAtraso} {d.diasAtraso === 1 ? "dia" : "dias"}
												</TableCell>
												<TableCell className='text-right font-semibold tabular-nums'>{formatCurrencyBRL(d.total)}</TableCell>
											</TableRow>,
											expandido ? (
												<TableRow key={`${chave}-boletos`} className='bg-muted/30 hover:bg-muted/30'>
													<TableCell />
													<TableCell colSpan={6} className='py-3'>
														<div className='overflow-hidden rounded-md border bg-background'>
															<Table className='text-xs'>
																<TableBody>
																	{d.boletos.map((b) => [
																		<TableRow key={b.id}>
																			<TableCell className='w-28'>
																				<Badge variant={b.origem === "antigo" ? "secondary" : "outline"} className='text-[10px]'>
																					{b.origem === "antigo" ? "sistema antigo" : "PDV"}
																				</Badge>
																			</TableCell>
																			<TableCell>
																				{b.referencia}
																				{d.documentos.length > 1 ? (
																					<span className='ml-2 font-mono text-[10px] text-muted-foreground'>
																						{formatarDocumento(b.documento)}
																					</span>
																				) : null}
																			</TableCell>
																			<TableCell className='text-muted-foreground'>{b.loja}</TableCell>
																			<TableCell>venceu {dataCurta(b.vencimento)}</TableCell>
																			<TableCell>
																				<Badge variant='destructive' className='text-[10px]' title={b.situacao}>
																					{ROTULOS[b.situacao] ?? b.situacao}
																				</Badge>
																			</TableCell>
																			<TableCell className='max-w-56 truncate font-mono text-[10px] text-muted-foreground'>
																				{b.linhaDigitavel ?? ""}
																			</TableCell>
																			<TableCell className='text-right font-medium tabular-nums'>{formatCurrencyBRL(b.valor)}</TableCell>
																			<TableCell className='w-28 text-right'>
																				<Button
																					size='sm'
																					variant={baixando === b.id ? "secondary" : "outline"}
																					onClick={(e) => {
																						e.stopPropagation();
																						setBaixando(baixando === b.id ? null : b.id);
																					}}>
																					<HandCoins className='size-3.5' />
																					Recebido
																				</Button>
																			</TableCell>
																		</TableRow>,
																		baixando === b.id ? (
																			<TableRow key={`${b.id}-baixa`} className='bg-muted/40 hover:bg-muted/40'>
																				<TableCell colSpan={8}>
																					<BaixaPeloPdv
																						boleto={b}
																						onFechar={() => setBaixando(null)}
																						onBaixado={(m) => {
																							setBaixando(null);
																							onBaixado(`${d.nome}: ${m}`);
																						}}
																					/>
																				</TableCell>
																			</TableRow>
																		) : null,
																	])}
																</TableBody>
															</Table>
														</div>
													</TableCell>
												</TableRow>
											) : null,
										];
									})}
								</TableBody>
							</Table>
						</div>
					</div>
				)}
			</CardContent>
		</Card>
	);
}
