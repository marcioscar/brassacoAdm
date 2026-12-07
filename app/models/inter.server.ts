import https from "node:https";

/**
 * Leitura do extrato do Banco Inter (só o escopo `extrato.read`), com as mesmas
 * integrações que o PDV usa — uma por CNPJ. Este app nunca pede escopo de
 * cobrança nem de pagamento.
 *
 * Variáveis por conta (MATRIZ, NRT, SDS): `INTER_<CONTA>_CLIENT_ID`,
 * `_CLIENT_SECRET`, `_CERT` e `_KEY` (PEM em base64) e, opcional,
 * `_CONTA_CORRENTE`; mais `INTER_BASE_URL`.
 */

export const CONTAS_INTER = [
	{ conta: "MATRIZ", loja: "QI", titular: "Brassaço" },
	{ conta: "NRT", loja: "NRT", titular: "Plastibra" },
	{ conta: "SDS", loja: "SDS", titular: "Sacobras" },
] as const;

/** Conta do Inter onde cai o pix de cada loja: QI e QNE (matriz e filial) dividem a da matriz. */
export const CONTA_INTER_DA_LOJA: Record<string, string> = { QI: "MATRIZ", QNE: "MATRIZ", NRT: "NRT", SDS: "SDS" };

export type CreditoInter = {
	id: string;
	dia: string;
	/** Data e hora em que entrou na conta, `YYYY-MM-DD hh:mm:ss` (horário de Brasília). */
	inclusao: string;
	tipo: string;
	valor: number;
	titulo: string;
	pagador: string;
	cpfCnpjPagador: string;
	/** txid do pix cobrado por QR (o PDV gera `PDV…`); vazio no pix direto na chave. */
	txid: string;
	/** Nosso número do boleto pago (boleto de cobrança); vazio nos outros créditos. */
	nossoNumero: string;
	/** Pix/boleto vindo de quem: nome, descrição do pix… para o usuário reconhecer. */
	descricao: string;
};

function config(conta: string) {
	const v = (s: string) => process.env[`INTER_${conta}_${s}`]?.trim() || null;
	const base = process.env.INTER_BASE_URL?.trim();
	const [clientId, clientSecret, cert, key] = [v("CLIENT_ID"), v("CLIENT_SECRET"), v("CERT"), v("KEY")];
	if (!base || !clientId || !clientSecret || !cert || !key) return null;
	const pem = (x: string) => (x.includes("-----BEGIN") ? x.replace(/\\n/g, "\n") : Buffer.from(x, "base64").toString("utf8"));
	return {
		host: new URL(base).host,
		clientId,
		clientSecret,
		contaCorrente: v("CONTA_CORRENTE"),
		agent: new https.Agent({ cert: pem(cert), key: pem(key), keepAlive: true }),
	};
}

type Config = NonNullable<ReturnType<typeof config>>;
const configs = new Map<string, Config | null>();
function configDa(conta: string) {
	if (!configs.has(conta)) configs.set(conta, config(conta));
	return configs.get(conta) ?? null;
}

export function interConfigurado(conta: string) {
	return configDa(conta) != null;
}

function pedir(c: Config, method: string, path: string, headers: Record<string, string>, body?: string) {
	return new Promise<{ status: number; corpo: string }>((ok, falha) => {
		const req = https.request({ host: c.host, path, method, agent: c.agent, headers, timeout: 30_000 }, (res) => {
			let corpo = "";
			res.setEncoding("utf8");
			res.on("data", (x) => (corpo += x));
			res.on("end", () => ok({ status: res.statusCode ?? 0, corpo }));
		});
		req.on("timeout", () => req.destroy(new Error("Inter não respondeu")));
		req.on("error", falha);
		req.end(body);
	});
}

/** O Inter às vezes cai por instantes (503) ou pede calma (429): tenta de novo antes de desistir. */
const ESPERAS_RETENTATIVA = [1_000, 3_000, 6_000];

async function pedirComRetentativa(c: Config, path: string, headers: Record<string, string>) {
	for (let tentativa = 0; ; tentativa++) {
		const r = await pedir(c, "GET", path, headers);
		const passageiro = r.status === 429 || r.status >= 500;
		if (!passageiro || tentativa >= ESPERAS_RETENTATIVA.length) return r;
		await new Promise((ok) => setTimeout(ok, ESPERAS_RETENTATIVA[tentativa]));
	}
}

// O endpoint de token aceita poucas chamadas por minuto por credencial (que o PDV
// também usa): guardamos o token até perto de vencer.
const tokens = new Map<string, { valor: string; expiraEm: number }>();

async function token(conta: string, c: Config) {
	const guardado = tokens.get(conta);
	if (guardado && guardado.expiraEm > Date.now() + 60_000) return guardado.valor;
	const { status, corpo } = await pedir(
		c,
		"POST",
		"/oauth/v2/token",
		{ "content-type": "application/x-www-form-urlencoded" },
		new URLSearchParams({
			client_id: c.clientId,
			client_secret: c.clientSecret,
			grant_type: "client_credentials",
			scope: "extrato.read",
		}).toString(),
	);
	if (status !== 200) throw new Error(`Inter ${conta}: falha ao obter token (${status})`);
	const dados = JSON.parse(corpo) as { access_token: string; expires_in: number };
	tokens.set(conta, { valor: dados.access_token, expiraEm: Date.now() + dados.expires_in * 1000 });
	return dados.access_token;
}

type TransacaoInter = {
	idTransacao: string;
	dataTransacao?: string;
	dataInclusao?: string;
	tipoTransacao?: string;
	tipoOperacao?: string;
	valor?: string | number;
	titulo?: string;
	descricao?: string;
	detalhes?: {
		nomePagador?: string;
		nomeEmpresaPagador?: string;
		cpfCnpjPagador?: string;
		descricaoPix?: string;
		txId?: string;
		nossoNumero?: string;
	};
};

/** Créditos do extrato de `de` a `ate` (`YYYY-MM-DD`, inclusive). */
export async function creditosInter(conta: string, de: string, ate: string): Promise<CreditoInter[]> {
	const c = configDa(conta);
	if (!c) throw new Error(`Inter ${conta}: sem credenciais no servidor`);
	const headers: Record<string, string> = { authorization: `Bearer ${await token(conta, c)}` };
	if (c.contaCorrente) headers["x-conta-corrente"] = c.contaCorrente;

	const creditos: CreditoInter[] = [];
	for (let pagina = 0; pagina < 50; pagina++) {
		const qs = new URLSearchParams({
			dataInicio: de,
			dataFim: ate,
			tipoOperacao: "C",
			pagina: String(pagina),
			tamanhoPagina: "1000",
		});
		const { status, corpo } = await pedirComRetentativa(c, `/banking/v2/extrato/completo?${qs}`, headers);
		if (status !== 200) {
			throw new Error(
				`Inter ${conta}: falha ao ler o extrato (${status}${status >= 500 ? ", o Inter está fora do ar; tente de novo em alguns minutos" : ""})`,
			);
		}
		const dados = JSON.parse(corpo) as { transacoes?: TransacaoInter[]; ultimaPagina?: boolean };
		for (const t of dados.transacoes ?? []) {
			if (t.tipoOperacao !== "C") continue;
			const d = t.detalhes ?? {};
			const pagador = (d.nomePagador || d.nomeEmpresaPagador || "").trim();
			creditos.push({
				id: t.idTransacao,
				dia: (t.dataTransacao ?? t.dataInclusao ?? "").slice(0, 10),
				inclusao: (t.dataInclusao ?? t.dataTransacao ?? "").slice(0, 19),
				tipo: t.tipoTransacao ?? "",
				valor: Number(t.valor ?? 0),
				titulo: t.titulo ?? "",
				pagador,
				cpfCnpjPagador: (d.cpfCnpjPagador ?? "").replace(/\D/g, ""),
				txid: (d.txId ?? "").trim(),
				nossoNumero: (d.nossoNumero ?? "").trim(),
				descricao: [pagador, d.descricaoPix].filter(Boolean).join(" · ") || t.descricao || t.titulo || "",
			});
		}
		if (dados.ultimaPagina !== false) break;
	}
	return creditos;
}
