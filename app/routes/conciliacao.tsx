import { Fragment, useState } from "react";
import { useFetcher, useSearchParams } from "react-router";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Route } from "./+types/conciliacao";
import { dataCivilISO, obterHojeDataCivilUTC, parseDataCivilISO, somarDiasCivil } from "~/lib/mes-ano";
import { formatCurrencyBRL } from "~/lib/formatters";
import { INICIO_FLUXO } from "~/lib/fluxo";
import {
	confirmarCartao,
	confirmarPix,
	DIAS_ANTES_PIX_ANTECIPADO,
	getConferenciaCartao,
	getConferenciaPix,
	getDiasCartao,
	getDiasPix,
	lerExtratosInter,
	type ConferenciaCartao,
	type ConferenciaPix,
	type DepositoMaquina,
	type DiaPix,
} from "~/models/conciliacao.server";
import { sincronizarStone, statusStone } from "~/models/stone.server";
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
	const inicioExtrato = dataCivilISO(somarDiasCivil(parseDataCivilISO(de) ?? hoje, -DIAS_ANTES_PIX_ANTECIPADO));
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

export async function action({ request }: Route.ActionArgs) {
	const formData = await request.formData();
	const intent = texto(formData, "intent");
	try {
		if (intent === "cartao") {
			await confirmarCartao(texto(formData, "stoneCode"), texto(formData, "dia"));
		} else if (intent === "cartoes") {
			const lista = JSON.parse(texto(formData, "itens") || "[]") as { stoneCode: string; dia: string }[];
			for (const c of lista) await confirmarCartao(c.stoneCode, c.dia);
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

const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
function rotuloDia(iso: string) {
	const [y, m, d] = iso.split("-").map(Number);
	return `${DIAS_SEMANA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

function rotuloConta(m: DepositoMaquina) {
	const contas = [...new Set(m.depositos.map((d) => `${d.agencia ?? "?"} / ${d.conta ?? "?"}`))];
	const banco = m.depositos[0]?.banco === "237" ? "Bradesco" : `Banco ${m.depositos[0]?.banco ?? "?"}`;
	return `${banco} ${contas.join(", ")}`;
}

/** Total depositado no dia por conta bancária, para bater com o extrato de cada conta. */
function totaisPorConta(maquinas: DepositoMaquina[]) {
	const porConta = new Map<string, { rotulo: string; valor: number; lojas: Set<string>; titulares: Set<string> }>();
	for (const m of maquinas) {
		for (const dep of m.depositos) {
			const banco = dep.banco === "237" ? "Bradesco" : `Banco ${dep.banco ?? "?"}`;
			const rotulo = `${banco} ${dep.agencia ?? "?"} / ${dep.conta ?? "?"}`;
			const atual = porConta.get(rotulo) ?? { rotulo, valor: 0, lojas: new Set(), titulares: new Set() };
			atual.valor += dep.valor;
			atual.lojas.add(m.loja);
			atual.titulares.add(m.titular.replace(/ filial$/, ""));
			porConta.set(rotulo, atual);
		}
	}
	return [...porConta.values()].sort((a, b) => a.rotulo.localeCompare(b.rotulo));
}

export default function Conciliacao({ loaderData }: Route.ComponentProps) {
	const { dias, status, cartoes, pix, conferencia, conferenciaPix } = loaderData;
	const [searchParams, setSearchParams] = useSearchParams();
	const fetcherTodos = useFetcher<typeof action>();
	const fetcherSync = useFetcher<typeof action>();

	const pendentes = cartoes.flatMap((d) => d.maquinas.filter((m) => m.status === "pendente").map((m) => ({ ...m, dia: d.dia })));
	const diasStone = status.reduce((s, m) => s + m.pendentes, 0);

	return (
		<div className='container mx-auto flex flex-col gap-4'>
			<div className='flex flex-wrap items-center gap-4'>
				<h1 className='text-2xl font-bold'>Conciliação</h1>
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
				{pendentes.length ? (
					<fetcherTodos.Form method='post'>
						<input type='hidden' name='intent' value='cartoes' />
						<input
							type='hidden'
							name='itens'
							value={JSON.stringify(pendentes.map((p) => ({ stoneCode: p.stoneCode, dia: p.dia })))}
						/>
						<Button type='submit' disabled={fetcherTodos.state !== "idle"}>
							Confirmar {pendentes.length} {pendentes.length === 1 ? "depósito" : "depósitos"} (
							{formatCurrencyBRL(pendentes.reduce((s, p) => s + p.valor, 0))})
						</Button>
					</fetcherTodos.Form>
				) : null}
				{diasStone > 0 ? (
					<fetcherSync.Form method='post'>
						<input type='hidden' name='intent' value='sincronizar' />
						<Button variant='outline' type='submit' disabled={fetcherSync.state !== "idle"}>
							{fetcherSync.state !== "idle"
								? "Baixando da Stone…"
								: `Baixar ${diasStone} ${diasStone === 1 ? "dia" : "dias"} da Stone`}
						</Button>
					</fetcherSync.Form>
				) : null}
			</div>

			<h2 className='text-lg font-semibold'>Cartões (Stone)</h2>
			<p className='text-sm text-muted-foreground'>
				Cada linha é o que a Stone depositou no banco naquele dia, por máquina. Confirmar lança uma receita de
				cartão na loja onde a máquina fica, com o valor depositado. Arquivos baixados até:{" "}
				{status
					.map((s) => `${s.loja} ${s.ultimoDia ? rotuloDia(s.ultimoDia) : s.temChave ? "nenhum" : "sem chave"}`)
					.join(" · ")}
				.
			</p>
			{fetcherTodos.data?.erro || fetcherSync.data?.erro ? (
				<p className='text-sm text-red-600'>{fetcherTodos.data?.erro || fetcherSync.data?.erro}</p>
			) : null}

			<ConferenciaCartoes conferencia={conferencia} />

			<div className='rounded-md border'>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Dia</TableHead>
							<TableHead>Loja</TableHead>
							<TableHead>Depositado em</TableHead>
							<TableHead className='text-right'>Valor</TableHead>
							<TableHead>Receita</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{cartoes.length === 0 ? (
							<TableRow>
								<TableCell colSpan={5} className='py-6 text-center text-muted-foreground'>
									Nenhum depósito da Stone no período.
								</TableCell>
							</TableRow>
						) : null}
						{cartoes.map((d) => {
							const confere = Math.abs(d.totalDigitado - d.totalStone) < 0.01;
							return (
								<Fragment key={d.dia}>
									{d.maquinas.map((m, i) => (
										<TableRow key={m.stoneCode}>
											<TableCell>{i === 0 ? rotuloDia(d.dia) : null}</TableCell>
											<TableCell>
												{m.loja}
												<span className='text-muted-foreground'> · máquina {m.titular}</span>
											</TableCell>
											<TableCell className='text-sm text-muted-foreground'>
												{rotuloConta(m)}
												{m.depositos.length > 1 ? (
													// Um valor por depósito, como cada linha aparece no extrato do Bradesco.
													<span className='mt-0.5 flex flex-wrap gap-x-3 font-mono text-xs tabular-nums'>
														{m.depositos.map((dep, j) => (
															<span key={dep.id ?? j}>{formatCurrencyBRL(dep.valor)}</span>
														))}
													</span>
												) : null}
											</TableCell>
											<TableCell className='text-right font-mono tabular-nums'>
												{formatCurrencyBRL(m.valor)}
												{Math.abs(m.previsto - m.valor) >= 0.05 ? (
													<span className='block text-xs text-amber-600' title='Soma das parcelas que a Stone previu pagar nesse dia'>
														previsto {formatCurrencyBRL(m.previsto)}
													</span>
												) : null}
											</TableCell>
											<TableCell>
												<StatusCartao maquina={m} dia={d.dia} />
											</TableCell>
										</TableRow>
									))}
									<TableRow className='hover:bg-transparent'>
										<TableCell />
										<TableCell colSpan={4} className='bg-muted/20 py-1.5'>
											<div className='flex flex-col gap-0.5 text-sm'>
												{totaisPorConta(d.maquinas).map((c) => (
													<div key={c.rotulo} className='flex flex-wrap items-baseline gap-x-2'>
														<span className='text-muted-foreground'>Total na conta</span>
														<span>
															{c.rotulo} ({[...c.titulares].join(" / ")})
														</span>
														<span className='font-mono font-medium tabular-nums'>{formatCurrencyBRL(c.valor)}</span>
														{c.lojas.size > 1 ? (
															<span className='text-xs text-muted-foreground'>← {[...c.lojas].join(" + ")}</span>
														) : null}
													</div>
												))}
											</div>
										</TableCell>
									</TableRow>
									{d.totalDigitado > 0 ? (
										<TableRow className='hover:bg-transparent'>
											<TableCell />
											<TableCell colSpan={2} className='text-sm text-muted-foreground'>
												Digitado à mão no dia (todas as lojas): {formatCurrencyBRL(d.totalDigitado)} · Stone:{" "}
												{formatCurrencyBRL(d.totalStone)}
											</TableCell>
											<TableCell />
											<TableCell>
												{confere ? (
													<Badge variant='secondary'>confere</Badge>
												) : (
													<span className='text-sm text-amber-600'>
														diferença {formatCurrencyBRL(d.totalDigitado - d.totalStone)}
													</span>
												)}
											</TableCell>
										</TableRow>
									) : null}
								</Fragment>
							);
						})}
					</TableBody>
				</Table>
			</div>

			<SecaoPix dias={pix.dias} erros={pix.erros} conferencia={conferenciaPix} />
		</div>
	);
}

const NOME_TIPO: Record<string, string> = { debito: "débito", credito: "crédito", "pre-pago": "pré-pago" };

/** Diferença de centavos é arredondamento: não conta como divergência. */
const TOLERANCIA = 0.05;

function ConferenciaCartoes({ conferencia }: { conferencia: ConferenciaCartao }) {
	const { atrasadas, vendas } = conferencia;
	const divergentes = vendas.filter((v) => Math.abs(v.diferenca) >= TOLERANCIA);
	const totalAtrasado = atrasadas.reduce((s, p) => s + p.liquido, 0);
	const [verTodos, setVerTodos] = useState(false);
	const linhas = verTodos ? vendas : divergentes;

	return (
		<div className='grid gap-4 lg:grid-cols-2'>
			<div className='rounded-md border p-4'>
				<h3 className='font-semibold'>Previsto x depositado</h3>
				{atrasadas.length === 0 ? (
					<p className='mt-1 text-sm text-emerald-700'>
						Tudo o que a Stone previu pagar até o último arquivo baixado foi depositado.
					</p>
				) : (
					<>
						<p className='mt-1 text-sm text-amber-700'>
							{atrasadas.length} {atrasadas.length === 1 ? "parcela prevista não foi paga" : "parcelas previstas não foram pagas"}:{" "}
							<span className='font-mono font-medium tabular-nums'>{formatCurrencyBRL(totalAtrasado)}</span>. Confira
							no portal da Stone se houve cancelamento, chargeback ou retenção.
						</p>
						<Table className='mt-2'>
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
											<span className='block text-xs text-amber-600'>
												{p.diasAtraso} {p.diasAtraso === 1 ? "dia" : "dias"} de atraso
											</span>
										</TableCell>
										<TableCell>{p.loja}</TableCell>
										<TableCell className='text-sm text-muted-foreground'>
											{p.vendaEm ? rotuloDia(p.vendaEm) : "?"} · {p.tipo ? NOME_TIPO[p.tipo] ?? p.tipo : "cartão"}
											{p.parcelas && p.parcelas > 1 ? ` · parcela ${p.parcela}/${p.parcelas}` : ""} · bruto{" "}
											{formatCurrencyBRL(p.bruto)}
										</TableCell>
										<TableCell className='text-right font-mono tabular-nums'>{formatCurrencyBRL(p.liquido)}</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</>
				)}
			</div>

			<div className='rounded-md border p-4'>
				<div className='flex flex-wrap items-center gap-2'>
					<h3 className='font-semibold'>Vendas no cartão: PDV x maquininha</h3>
					{vendas.length ? (
						<Button size='sm' variant='ghost' className='ml-auto h-7' onClick={() => setVerTodos((v) => !v)}>
							{verTodos ? "Só as diferenças" : "Ver todos os dias"}
						</Button>
					) : null}
				</div>
				{divergentes.length === 0 && !verTodos ? (
					<p className='mt-1 text-sm text-emerald-700'>
						{vendas.length
							? "Em todos os dias e lojas, o cartão do PDV bate com o que a maquininha da loja passou."
							: "Ainda não há dias baixados da Stone no período."}
					</p>
				) : (
					<>
						<p className='mt-1 text-sm text-muted-foreground'>
							Diferença positiva: o PDV registrou cartão que não passou na maquininha da loja. Negativa: passou na
							maquininha sem venda de cartão no PDV (lançada em outra forma, ou a venda ficou no dia seguinte).
						</p>
						<Table className='mt-2'>
							<TableHeader>
								<TableRow>
									<TableHead>Dia</TableHead>
									<TableHead>Loja</TableHead>
									<TableHead className='text-right'>PDV</TableHead>
									<TableHead className='text-right'>Maquininha</TableHead>
									<TableHead className='text-right'>Diferença</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{linhas.map((v) => {
									const difere = Math.abs(v.diferenca) >= TOLERANCIA;
									return (
										<TableRow key={`${v.dia}-${v.loja}`}>
											<TableCell>{rotuloDia(v.dia)}</TableCell>
											<TableCell>{v.loja}</TableCell>
											<TableCell className='text-right font-mono tabular-nums'>
												{formatCurrencyBRL(v.pdv)}
												<span className='block text-xs text-muted-foreground'>{v.pdvVendas} vendas</span>
											</TableCell>
											<TableCell className='text-right font-mono tabular-nums'>
												{formatCurrencyBRL(v.stone)}
												<span className='block text-xs text-muted-foreground'>{v.stoneVendas} vendas</span>
											</TableCell>
											<TableCell
												className={`text-right font-mono tabular-nums ${difere ? "text-amber-600" : "text-muted-foreground"}`}>
												{difere ? formatCurrencyBRL(v.diferenca) : "confere"}
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					</>
				)}
			</div>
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
				<Badge variant='outline'>lançada {formatCurrencyBRL(maquina.valorLancado ?? 0)}</Badge>
				{form("Atualizar", "outline")}
			</span>
		) : (
			<Badge variant='secondary'>lançada</Badge>
		);
	}
	if (maquina.status === "manual") return <Badge variant='secondary'>já digitada</Badge>;
	return form("Confirmar", "default");
}

const NOME_CONTA_INTER: Record<string, string> = { MATRIZ: "Matriz", NRT: "NRT", SDS: "SDS" };

function ConferenciaPixBoletos({ conferencia }: { conferencia: ConferenciaPix }) {
	const { resumo, naoEncontrados, cobrancas } = conferencia;
	const totalCobrancas = cobrancas.reduce((s, c) => s + c.valor, 0);

	return (
		<div className='grid gap-4 lg:grid-cols-2'>
			<div className='rounded-md border p-4'>
				<h3 className='font-semibold'>Pix do PDV x extrato</h3>
				<p className='mt-1 text-sm text-muted-foreground'>
					Cada pix registrado no PDV tem que estar no extrato da conta da loja: o do QR pelo código da cobrança; o
					antecipado pelo valor, de até {DIAS_ANTES_PIX_ANTECIPADO} dias antes da venda a um dia depois.
				</p>
				<div className='mt-2 flex flex-col gap-0.5 text-sm'>
					{resumo.map((r) => (
						<div key={r.conta} className='flex flex-wrap gap-x-3'>
							<span className='w-36 font-medium'>
								Inter {NOME_CONTA_INTER[r.conta] ?? r.conta}{" "}
								<span className='font-normal text-muted-foreground'>({r.lojas.join(" + ")})</span>
							</span>
							<span className={r.qr.achados < r.qr.total ? "text-amber-700" : "text-muted-foreground"}>
								QR {r.qr.achados}/{r.qr.total}
							</span>
							<span className={r.antecipado.achados < r.antecipado.total ? "text-amber-700" : "text-muted-foreground"}>
								antecipado {r.antecipado.achados}/{r.antecipado.total}
							</span>
						</div>
					))}
				</div>
				{naoEncontrados.length === 0 ? (
					<p className='mt-2 text-sm text-emerald-700'>Todos os pix do PDV no período estão no extrato.</p>
				) : (
					<Table className='mt-2'>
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
										{p.vendaNumero != null ? <span className='block text-xs text-muted-foreground'>venda #{p.vendaNumero}</span> : null}
									</TableCell>
									<TableCell>{p.loja}</TableCell>
									<TableCell className='text-sm'>
										{p.forma === "qr" ? "QR do PDV" : "antecipado"}
										{p.pagador ? <span className='block text-xs text-muted-foreground'>de {p.pagador}</span> : null}
										{p.conferidoNoPdv ? (
											<Badge variant='outline' className='mt-0.5'>
												conferido no PDV
											</Badge>
										) : null}
									</TableCell>
									<TableCell className='text-right font-mono tabular-nums'>{formatCurrencyBRL(p.valor)}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
				{naoEncontrados.length ? (
					<p className='mt-2 text-xs text-muted-foreground'>
						Antecipado não encontrado: o cliente pode ter pago em outra conta, em partes, ou um valor diferente do da
						venda. Confira no extrato.
					</p>
				) : null}
			</div>

			<div className='rounded-md border p-4'>
				<h3 className='font-semibold'>Boletos e cobranças vencidos</h3>
				{cobrancas.length === 0 ? (
					<p className='mt-1 text-sm text-emerald-700'>Nenhum boleto ou cobrança do PDV vencido sem pagamento.</p>
				) : (
					<>
						<p className='mt-1 text-sm text-amber-700'>
							{cobrancas.length} {cobrancas.length === 1 ? "cobrança vencida" : "cobranças vencidas"} sem pagamento:{" "}
							<span className='font-mono font-medium tabular-nums'>{formatCurrencyBRL(totalCobrancas)}</span>.
						</p>
						<Table className='mt-2'>
							<TableHeader>
								<TableRow>
									<TableHead>Vencimento</TableHead>
									<TableHead>Cliente</TableHead>
									<TableHead>Situação</TableHead>
									<TableHead className='text-right'>Valor</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{cobrancas.map((c, i) => (
									<TableRow key={`${c.loja}-${c.vendaNumero}-${c.parcela}-${i}`}>
										<TableCell>{rotuloDia(c.vencimento)}</TableCell>
										<TableCell className='text-sm'>
											{c.cliente ?? "Cliente"}
											<span className='block text-xs text-muted-foreground'>
												{c.loja} · {c.tipo}
												{c.vendaNumero != null ? ` · venda #${c.vendaNumero}` : ""}
												{c.parcelas > 1 ? ` · parcela ${c.parcela}/${c.parcelas}` : ""}
											</span>
										</TableCell>
										<TableCell>
											<Badge variant='outline' className={c.situacao === "EXPIRADO" ? "border-red-300 text-red-700" : "border-amber-300 text-amber-700"}>
												{c.situacao === "EXPIRADO" ? "expirado" : "atrasado"}
											</Badge>
										</TableCell>
										<TableCell className='text-right font-mono tabular-nums'>{formatCurrencyBRL(c.valor)}</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</>
				)}
			</div>
		</div>
	);
}

/** Desmarcados por padrão: os já desmarcados e, se ainda não lançado, os vindos de empresa do grupo. */
function excluidosPadrao(d: DiaPix) {
	return d.creditos.filter((c) => c.excluido || (d.status === "pendente" && c.proprio)).map((c) => c.id);
}

function SecaoPix({ dias, erros, conferencia }: { dias: DiaPix[]; erros: string[]; conferencia: ConferenciaPix }) {
	const fetcherTodos = useFetcher<typeof action>();
	const [abertos, setAbertos] = useState<Set<string>>(new Set());
	const pendentes = dias.filter((d) => d.status === "pendente");
	const valorPadrao = (d: DiaPix) => {
		const fora = new Set(excluidosPadrao(d));
		return d.creditos.filter((c) => !fora.has(c.id)).reduce((s, c) => s + c.valor, 0);
	};
	function alternar(k: string) {
		setAbertos((atual) => {
			const novo = new Set(atual);
			if (novo.has(k)) novo.delete(k);
			else novo.add(k);
			return novo;
		});
	}

	return (
		<>
			<div className='flex flex-wrap items-center gap-4'>
				<h2 className='text-lg font-semibold'>Pix e boletos (Inter)</h2>
				{pendentes.length ? (
					<fetcherTodos.Form method='post'>
						<input type='hidden' name='intent' value='pixs' />
						<input
							type='hidden'
							name='itens'
							value={JSON.stringify(pendentes.map((d) => ({ conta: d.conta, dia: d.dia, excluir: excluidosPadrao(d) })))}
						/>
						<Button type='submit' disabled={fetcherTodos.state !== "idle"}>
							Confirmar {pendentes.length} {pendentes.length === 1 ? "dia" : "dias"} de pix (
							{formatCurrencyBRL(pendentes.reduce((s, d) => s + valorPadrao(d), 0))})
						</Button>
					</fetcherTodos.Form>
				) : null}
			</div>
			<p className='text-sm text-muted-foreground'>
				Cada linha é o que entrou na conta do Inter no dia (pix e boletos), até ontem. Abra o dia e desmarque o que
				não é venda (empréstimo, aporte, transferência entre contas); o que vem de empresa do grupo já vem
				desmarcado. Confirmar lança uma receita de pix na loja da conta (Matriz → QI).
			</p>
			{erros.length ? <p className='text-sm text-red-600'>{erros.join(" · ")}</p> : null}
			{fetcherTodos.data?.erro ? <p className='text-sm text-red-600'>{fetcherTodos.data.erro}</p> : null}
			<ConferenciaPixBoletos conferencia={conferencia} />
			<div className='rounded-md border'>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Dia</TableHead>
							<TableHead>Loja</TableHead>
							<TableHead>Créditos</TableHead>
							<TableHead className='text-right'>Valor</TableHead>
							<TableHead>Receita</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{dias.length === 0 ? (
							<TableRow>
								<TableCell colSpan={5} className='py-6 text-center text-muted-foreground'>
									Nenhum crédito no Inter no período.
								</TableCell>
							</TableRow>
						) : null}
						{dias.map((d) => {
							const k = `${d.conta}|${d.dia}`;
							return <LinhaPix key={k} dia={d} aberto={abertos.has(k)} alternar={() => alternar(k)} />;
						})}
					</TableBody>
				</Table>
			</div>
		</>
	);
}

function LinhaPix({ dia: d, aberto, alternar }: { dia: DiaPix; aberto: boolean; alternar: () => void }) {
	const fetcher = useFetcher<typeof action>();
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
		<>
			<TableRow>
				<TableCell>{rotuloDia(d.dia)}</TableCell>
				<TableCell>
					{d.loja}
					<span className='text-muted-foreground'> · Inter {d.titular}</span>
				</TableCell>
				<TableCell>
					<button type='button' className='inline-flex items-center gap-1 text-sm hover:underline' onClick={alternar}>
						{aberto ? <ChevronDown className='size-4' /> : <ChevronRight className='size-4' />}
						{d.creditos.length} {d.creditos.length === 1 ? "crédito" : "créditos"}
						{fora.size ? <Badge variant='outline'>{fora.size} fora</Badge> : null}
					</button>
				</TableCell>
				<TableCell className='text-right font-mono tabular-nums'>{formatCurrencyBRL(valor)}</TableCell>
				<TableCell>
					{d.status === "lancada" ? (
						mudou ? (
							<span className='inline-flex items-center gap-2'>
								<Badge variant='outline'>lançada {formatCurrencyBRL(d.valorLancado ?? 0)}</Badge>
								{botao("Atualizar", "outline")}
							</span>
						) : (
							<Badge variant='secondary'>lançada</Badge>
						)
					) : d.status === "manual" ? (
						<span className='inline-flex items-center gap-2 text-sm'>
							<Badge variant='secondary'>já digitada</Badge>
							{Math.abs(d.valorDigitado - valor) >= 0.01 ? (
								<span className='text-amber-600'>digitado {formatCurrencyBRL(d.valorDigitado)}</span>
							) : null}
						</span>
					) : (
						botao("Confirmar", "default")
					)}
				</TableCell>
			</TableRow>
			{aberto ? (
				<TableRow className='hover:bg-transparent'>
					<TableCell colSpan={5} className='bg-muted/20'>
						<ul className='divide-y'>
							{d.creditos.map((c) => (
								<li key={c.id} className='flex items-center gap-3 py-1.5 text-sm'>
									<input
										type='checkbox'
										className='size-4'
										checked={!fora.has(c.id)}
										disabled={d.status === "manual"}
										onChange={() => marcar(c.id)}
									/>
									<span className='w-12 shrink-0 font-mono text-xs text-muted-foreground tabular-nums'>
										{c.inclusao.slice(11, 16)}
									</span>
									<span className='w-28 shrink-0 text-right font-mono tabular-nums'>{formatCurrencyBRL(c.valor)}</span>
									<Badge variant='outline'>{c.tipo === "BOLETO_COBRANCA" ? "boleto" : c.tipo.toLowerCase()}</Badge>
									<span className={`min-w-0 flex-1 truncate ${fora.has(c.id) ? "text-muted-foreground line-through" : ""}`}>
										{c.descricao || c.titulo}
									</span>
									{c.proprio ? <span className='text-xs text-amber-600'>empresa do grupo</span> : null}
								</li>
							))}
						</ul>
					</TableCell>
				</TableRow>
			) : null}
		</>
	);
}
