import { timingSafeEqual } from "node:crypto";
import { dataCivilISO, obterHojeDataCivilUTC, parseDataCivilISO, somarDiasCivil } from "~/lib/mes-ano";
import { DIAS_ANTES_PIX_PELO_NOME, INICIO_FLUXO } from "~/lib/fluxo";
import {
	getConferenciaCartao,
	getConferenciaPix,
	getDiasCartao,
	getDiasPix,
	lerExtratosInter,
} from "~/models/conciliacao.server";
import { sincronizarStone, statusStone } from "~/models/stone.server";
import { getContasAPagar } from "~/models/despesas.server";
import { consultarInadimplentesPdv } from "~/models/pdv.server";
import { montarFluxoCaixa, movimentoRealizado } from "~/models/fluxo-caixa.server";
import { getSaldos } from "~/models/saldos.server";

/**
 * Conector (servidor MCP) do financeiro, SÓ DE LEITURA, para o Claude (Duet,
 * claude.ai) acompanhar as contas: pendências da conciliação, contas a pagar,
 * inadimplentes e fluxo de caixa. Nenhuma ferramenta lança, dá baixa ou paga.
 *
 * Acesso: `POST /mcp/<FINANCEIRO_MCP_CHAVE>` (o conector do Claude só guarda a
 * URL) ou `POST /mcp` com `Authorization: Bearer <chave>`. Sem a variável no
 * servidor, o conector fica desligado. Protocolo MCP "streamable HTTP" sem
 * sessão: cada POST é uma mensagem JSON-RPC e a resposta vem em JSON.
 */

const VERSOES_PROTOCOLO = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LOJAS = ["QI", "QNE", "NRT", "SDS"];
/** Diferença menor que isso é arredondamento (a mesma regra da tela). */
const TOLERANCIA = 0.05;
/** Arquivos da Stone baixados por consulta, como no carregamento da tela. */
const AUTO_SINCRONIZAR_ATE = 12;

export function mcpLigado() {
	return Boolean(process.env.FINANCEIRO_MCP_CHAVE?.trim());
}

export function chaveMcpValida(recebida: string | null | undefined) {
	const esperada = process.env.FINANCEIRO_MCP_CHAVE?.trim();
	if (!esperada || !recebida) return false;
	const a = Buffer.from(esperada);
	const b = Buffer.from(recebida);
	return a.length === b.length && timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Ferramentas
// ---------------------------------------------------------------------------

const r2 = (v: number) => Math.round(v * 100) / 100;
const soma = <T>(lista: T[], valor: (x: T) => number) => r2(lista.reduce((s, x) => s + valor(x), 0));
const inteiroEntre = (v: unknown, min: number, max: number, padrao: number) => {
	const n = Math.round(Number(v));
	return Number.isFinite(n) && n >= min && n <= max ? n : padrao;
};
const lojaOuNull = (v: unknown) => (typeof v === "string" && LOJAS.includes(v.toUpperCase()) ? v.toUpperCase() : null);

type Ferramenta = {
	name: string;
	title: string;
	description: string;
	inputSchema: Record<string, unknown>;
	executar: (args: Record<string, unknown>, base: string) => Promise<unknown>;
};

async function stoneEmDia() {
	let status = await statusStone();
	if (status.some((m) => m.pendentes > 0)) {
		await sincronizarStone(AUTO_SINCRONIZAR_ATE);
		status = await statusStone();
	}
	return status;
}

async function pendenciasConciliacao(args: Record<string, unknown>, base: string) {
	const dias = inteiroEntre(args.dias, 1, 60, 15);
	const hoje = obterHojeDataCivilUTC();
	const desde = dataCivilISO(somarDiasCivil(hoje, -(dias - 1)));
	const de = desde < INICIO_FLUXO ? INICIO_FLUXO : desde;
	const ontem = dataCivilISO(somarDiasCivil(hoje, -1));

	const status = await stoneEmDia();
	const inicioExtrato = dataCivilISO(somarDiasCivil(parseDataCivilISO(de) ?? hoje, -DIAS_ANTES_PIX_PELO_NOME));
	const extratos = await lerExtratosInter(inicioExtrato, ontem);
	const [cartoes, pix, cartao, conferenciaPix] = await Promise.all([
		getDiasCartao(de, dataCivilISO(hoje)),
		getDiasPix(de, ontem, extratos),
		getConferenciaCartao(de, new Map(status.map((s) => [s.stoneCode, s.ultimoDia]))),
		getConferenciaPix(de, ontem, extratos),
	]);

	const maquinas = cartoes.flatMap((d) => d.maquinas.map((m) => ({ dia: d.dia, ...m })));
	const depositosALancar = maquinas.filter((m) => m.status === "pendente");
	const pixALancar = pix.dias.filter((d) => d.status === "pendente");
	// Fica de fora o dia cuja diferença é toda de cobranças da Stone já lançadas como despesa.
	const depositoDiferente = maquinas.filter((m) => {
		if (m.previsto <= 0 || Math.abs(m.valor - m.previsto) < TOLERANCIA) return false;
		const explicada = Math.abs(m.valor - m.previsto - soma(m.eventos, (e) => e.valor)) < TOLERANCIA;
		return !explicada || m.eventos.some((e) => !e.lancada);
	});
	const diferencasCartao = cartao.vendas.filter((v) => Math.abs(v.diferenca) >= TOLERANCIA && !v.explicacao?.vale);

	return {
		periodo: { de, ate: dataCivilISO(hoje), pixAte: ontem, observacao: "O extrato do Inter é lido só até ontem (o de hoje ainda está incompleto)." },
		tela: `${base}/conciliacao?dias=${[7, 15, 30, 60].find((d) => d >= dias) ?? 60}`,
		stone: status.map((s) => ({ loja: s.loja, maquina: s.apelido, ultimoArquivo: s.ultimoDia, arquivosPendentes: s.pendentes })),
		errosInter: [...extratos.erros, ...pix.erros],
		aLancar: {
			observacao: "Recebimentos que já estão no banco e ainda não viraram receita no financeiro (o usuário confirma na tela).",
			depositosCartao: { quantidade: depositosALancar.length, total: soma(depositosALancar, (m) => m.valor) },
			pix: { quantidade: pixALancar.length, total: soma(pixALancar, (d) => d.valor) },
		},
		cartao: {
			parcelasStoneAtrasadas: cartao.atrasadas.map((p) => ({
				loja: p.loja,
				previstaEm: p.previstaEm,
				vendaEm: p.vendaEm,
				parcela: p.parcelas ? `${p.parcela}/${p.parcelas}` : String(p.parcela),
				liquido: p.liquido,
				diasAtraso: p.diasAtraso,
			})),
			depositoDiferenteDoPrevisto: depositoDiferente.map((m) => ({
				dia: m.dia,
				loja: m.loja,
				maquina: m.apelido,
				depositado: m.valor,
				previsto: m.previsto,
				diferenca: r2(m.valor - m.previsto),
				cobrancasDaStone: m.eventos.map((e) => ({ descricao: e.descricao, valor: e.valor, jaLancadaComoDespesa: e.lancada })),
			})),
			vendasPdvDiferenteDaMaquininha: diferencasCartao.map((v) => ({
				dia: v.dia,
				loja: v.loja,
				pdv: v.pdv,
				pdvVendas: v.pdvVendas,
				maquininha: v.stone,
				maquininhaVendas: v.stoneVendas,
				diferenca: v.diferenca,
			})),
		},
		pix: {
			resumoPorConta: conferenciaPix.resumo,
			pixDoPdvSemCreditoNoExtrato: conferenciaPix.naoEncontrados,
			cobrancasRecebidasNoPdvSemCreditoNoExtrato: conferenciaPix.recebidosSemExtrato,
			cobrancasAtrasadas: conferenciaPix.cobrancas.map((c) => ({
				loja: c.loja,
				cliente: c.cliente,
				vendaNumero: c.vendaNumero,
				parcela: `${c.parcela}/${c.parcelas}`,
				tipo: c.tipo,
				situacao: c.situacao,
				vencimento: c.vencimento,
				valor: c.valor,
				pagamentoAchadoNoExtrato: c.pagamento,
			})),
			achadosAproximados: conferenciaPix.achadosAproximados.length,
		},
	};
}

async function contasAPagar(args: Record<string, unknown>, base: string) {
	const dias = inteiroEntre(args.dias, 0, 90, 7);
	const loja = lojaOuNull(args.loja);
	const hoje = obterHojeDataCivilUTC();
	const hojeISO = dataCivilISO(hoje);
	const ate = dataCivilISO(somarDiasCivil(hoje, dias));
	const abertas = await getContasAPagar({ status: "abertos", ate });
	const lista = abertas
		.filter((d) => !loja || d.loja === loja)
		.map((d) => ({
			vencimento: d.data ? dataCivilISO(d.data) : null,
			fornecedor: d.fornecedor,
			descricao: d.descricao,
			conta: d.conta,
			loja: d.loja,
			valor: r2(Number(d.valor || 0)),
			temBoleto: Boolean(d.boleto),
		}))
		.sort((a, b) => (a.vencimento ?? "").localeCompare(b.vencimento ?? ""));
	const vencidas = lista.filter((d) => d.vencimento && d.vencimento < hojeISO);
	const aVencer = lista.filter((d) => !d.vencimento || d.vencimento >= hojeISO);
	return {
		hoje: hojeISO,
		ate,
		loja: loja ?? "todas",
		tela: `${base}/contas_a_pagar`,
		vencidas: { quantidade: vencidas.length, total: soma(vencidas, (d) => d.valor), itens: vencidas },
		aVencer: { quantidade: aVencer.length, total: soma(aVencer, (d) => d.valor), itens: aVencer },
	};
}

async function inadimplentes(args: Record<string, unknown>, base: string) {
	const loja = lojaOuNull(args.loja);
	const limite = inteiroEntre(args.limite, 1, 200, 30);
	const c = await consultarInadimplentesPdv(loja);
	const devedor = (d: (typeof c.devedores)[number]) => ({
		nome: d.nomeFantasia || d.nome,
		documento: d.documento,
		telefone: d.telefone,
		total: d.total,
		diasAtraso: d.diasAtraso,
		boletos: d.boletos.map((b) => ({ loja: b.loja, referencia: b.referencia, vencimento: b.vencimento, valor: b.valor, situacao: b.situacao })),
	});
	return {
		loja: loja ?? "todas",
		tela: `${base}/inadimplentes${loja ? `?loja=${loja}` : ""}`,
		resumo: c.resumo,
		devedores: { quantidade: c.devedores.length, mostrando: Math.min(limite, c.devedores.length), lista: c.devedores.slice(0, limite).map(devedor) },
		expirados: { quantidade: c.expirados.length, total: soma(c.expirados, (d) => d.total) },
		ultimosPagamentos: c.pagamentos.slice(0, 15),
	};
}

async function fluxoDeCaixa(args: Record<string, unknown>, base: string) {
	const dias = inteiroEntre(args.dias, 1, 90, 30);
	const loja = lojaOuNull(args.loja);
	const status = await stoneEmDia();
	const hoje = obterHojeDataCivilUTC();
	const fluxo = await montarFluxoCaixa(hoje, somarDiasCivil(hoje, dias - 1), status);
	const daLoja = <T extends { loja: string | null }>(i: T) => !loja || i.loja === loja;
	const itens = fluxo.itens.filter(daLoja);
	const atrasados = fluxo.atrasados.filter(daLoja);

	// Saldo informado + o que entrou e saiu desde então = saldo de hoje (só na visão de todas as lojas).
	let saldoHoje: number | null = null;
	if (!loja) {
		const saldos = await getSaldos();
		const dataSaldo = saldos.map((s) => s.data).sort()[0];
		if (dataSaldo) {
			const realizado = await movimentoRealizado(parseDataCivilISO(dataSaldo) ?? hoje, hoje);
			saldoHoje = r2(saldos.reduce((s, x) => s + x.valor, 0) + realizado.recebido - realizado.pago);
		}
	}

	const porDia = new Map<string, { entradas: number; saidas: number }>();
	for (const i of itens) {
		const d = porDia.get(i.data) ?? { entradas: 0, saidas: 0 };
		if (i.tipo === "entrada") d.entradas += i.valor;
		else d.saidas += i.valor;
		porDia.set(i.data, d);
	}
	let acumulado = saldoHoje ?? 0;
	let menor: { dia: string; saldo: number } | null = null;
	const dias_ = [...porDia.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([dia, d]) => {
			acumulado += d.entradas - d.saidas;
			if (!menor || acumulado < menor.saldo) menor = { dia, saldo: r2(acumulado) };
			return { dia, entradas: r2(d.entradas), saidas: r2(d.saidas), acumulado: r2(acumulado) };
		});
	const entradas = itens.filter((i) => i.tipo === "entrada");
	const saidas = itens.filter((i) => i.tipo === "saida");
	return {
		hoje: fluxo.hoje,
		ate: fluxo.ate,
		loja: loja ?? "todas",
		tela: `${base}/fluxo_caixa`,
		saldoHoje,
		observacao: saldoHoje == null
			? "Sem saldo de partida (só existe na visão de todas as lojas, com os saldos digitados na tela): o acumulado é só o resultado do período."
			: "saldoHoje = saldos digitados na tela + receitas lançadas − despesas pagas desde então.",
		totais: { entradas: soma(entradas, (i) => i.valor), saidas: soma(saidas, (i) => i.valor), resultado: r2(soma(entradas, (i) => i.valor) - soma(saidas, (i) => i.valor)) },
		menorSaldoNoPeriodo: menor,
		porDia: dias_,
		atrasados: { quantidade: atrasados.length, itens: atrasados },
	};
}

const PROPRIEDADE_LOJA = { type: "string", enum: LOJAS, description: "Loja: QI, QNE, NRT ou SDS (Sacobras). Sem ela, todas." };

const FERRAMENTAS: Ferramenta[] = [
	{
		name: "pendencias_conciliacao",
		title: "Pendências da conciliação",
		description:
			"Confere o que a loja vendeu contra o que entrou no banco (tela Conciliação): parcelas da Stone que não foram depositadas, depósitos diferentes do previsto (e as cobranças da Stone que explicam), dias em que as vendas no cartão do PDV não batem com a maquininha, pix do PDV sem crédito no extrato do Inter, boletos/cobranças que o PDV deu como recebidos sem crédito no extrato, cobranças atrasadas (com o pagamento achado no extrato, quando há) e quantos depósitos e pix ainda faltam lançar como receita. Só lê.",
		inputSchema: {
			type: "object",
			properties: { dias: { type: "integer", minimum: 1, maximum: 60, description: "Quantos dias para trás, contando hoje (padrão 15)." } },
			additionalProperties: false,
		},
		executar: pendenciasConciliacao,
	},
	{
		name: "contas_a_pagar",
		title: "Contas a pagar",
		description: "Despesas em aberto (não pagas): as vencidas e as que vencem de hoje até daqui a N dias, com fornecedor, conta, loja e valor. Só lê.",
		inputSchema: {
			type: "object",
			properties: {
				dias: { type: "integer", minimum: 0, maximum: 90, description: "Vencendo até quantos dias à frente (padrão 7; 0 = só hoje)." },
				loja: PROPRIEDADE_LOJA,
			},
			additionalProperties: false,
		},
		executar: contasAPagar,
	},
	{
		name: "inadimplentes",
		title: "Inadimplentes",
		description: "Clientes com boletos/cobranças vencidos, do PDV (tela Inadimplentes): resumo (vencido, expirado, a vencer, recebido em 30 dias), devedores com valor e dias de atraso, expirados e últimos pagamentos. Só lê.",
		inputSchema: {
			type: "object",
			properties: {
				loja: PROPRIEDADE_LOJA,
				limite: { type: "integer", minimum: 1, maximum: 200, description: "Quantos devedores listar, dos maiores (padrão 30)." },
			},
			additionalProperties: false,
		},
		executar: inadimplentes,
	},
	{
		name: "fluxo_de_caixa",
		title: "Fluxo de caixa",
		description: "Previsão de entradas (Stone, cartão estimado, cobranças e boletos do Inter) e saídas (contas a pagar, folha) de hoje até N dias, por dia, com o saldo de hoje, o acumulado e o menor saldo do período; mais o que está atrasado. Só lê.",
		inputSchema: {
			type: "object",
			properties: {
				dias: { type: "integer", minimum: 1, maximum: 90, description: "Quantos dias à frente, contando hoje (padrão 30)." },
				loja: PROPRIEDADE_LOJA,
			},
			additionalProperties: false,
		},
		executar: fluxoDeCaixa,
	},
];

// ---------------------------------------------------------------------------
// JSON-RPC
// ---------------------------------------------------------------------------

type Mensagem = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const erroRpc = (id: Mensagem["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function responder(m: Mensagem, base: string) {
	const id = m.id;
	switch (m.method) {
		case "initialize": {
			const pedida = String(m.params?.protocolVersion ?? "");
			return {
				jsonrpc: "2.0",
				id,
				result: {
					protocolVersion: VERSOES_PROTOCOLO.includes(pedida) ? pedida : VERSOES_PROTOCOLO[0],
					capabilities: { tools: { listChanged: false } },
					serverInfo: { name: "brassaco-financeiro", title: "Financeiro BrasSaco", version: "1.0.0" },
					instructions:
						"Financeiro das lojas BrasSaco (QI, QNE, NRT e SDS/Sacobras). Tudo aqui é só leitura: para lançar, dar baixa ou marcar algo, o usuário usa as telas (cada resposta traz o link em `tela`). Valores em reais; datas YYYY-MM-DD no horário de Brasília. Responda em português.",
				},
			};
		}
		case "ping":
			return { jsonrpc: "2.0", id, result: {} };
		case "tools/list":
			return {
				jsonrpc: "2.0",
				id,
				result: {
					tools: FERRAMENTAS.map(({ executar: _, ...f }) => ({
						...f,
						annotations: { title: f.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
					})),
				},
			};
		case "tools/call": {
			const nome = String(m.params?.name ?? "");
			const f = FERRAMENTAS.find((x) => x.name === nome);
			if (!f) return erroRpc(id, -32602, `Ferramenta desconhecida: ${nome}`);
			const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
			try {
				const resultado = await f.executar(args, base);
				return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(resultado) }], isError: false } };
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Erro ao consultar o financeiro: ${msg}` }], isError: true } };
			}
		}
		default:
			return erroRpc(id, -32601, `Método não suportado: ${m.method}`);
	}
}

/** Uma requisição POST do protocolo: mensagem única ou lote. */
export async function atenderMcp(corpo: unknown, base: string): Promise<Response> {
	const lote = Array.isArray(corpo);
	const mensagens = (lote ? corpo : [corpo]) as Mensagem[];
	if (!mensagens.length || mensagens.some((m) => !m || typeof m !== "object")) {
		return Response.json(erroRpc(null, -32600, "Requisição inválida"), { status: 400 });
	}
	// Notificações e respostas (sem método com id) não têm resposta.
	const pedidos = mensagens.filter((m) => m.method && m.id !== undefined && m.id !== null);
	if (!pedidos.length) return new Response(null, { status: 202 });
	const respostas = await Promise.all(pedidos.map((m) => responder(m, base)));
	return Response.json(lote ? respostas : respostas[0]);
}
