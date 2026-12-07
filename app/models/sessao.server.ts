import { createHash } from "node:crypto";
import { createContext, createCookieSessionStorage, redirect } from "react-router";
import { urlDoPdv } from "~/models/pdv.server";

/**
 * Login do financeiro com o e-mail e a senha do PDV, só para gerentes.
 *
 * A senha é conferida pelo PDV (`/api/financeiro/entrar`, com a mesma trava de
 * cinco erros de lá); aqui fica só a sessão, num cookie assinado. O segredo do
 * cookie é `SESSION_SECRET` ou, sem ela, derivado da `PDV_API_KEY` — assim não
 * há variável nova para configurar. De meia em meia hora a sessão pergunta ao
 * PDV se a pessoa ainda é gerente ativa: quem perde o acesso lá sai daqui também.
 */

export type UsuarioFinanceiro = { id: string; nome: string; email: string };

type Sessao = { usuario: UsuarioFinanceiro; conferidoEm: number };

const RECONFERIR_A_CADA_MS = 30 * 60_000;
const DIAS_DE_SESSAO = 7;

let armazem: ReturnType<typeof createCookieSessionStorage<Sessao>> | null = null;

function obterArmazem() {
	if (armazem) return armazem;
	const base = process.env.SESSION_SECRET?.trim() || process.env.PDV_API_KEY?.trim();
	if (!base && process.env.NODE_ENV === "production") {
		throw new Error("Falta PDV_API_KEY (ou SESSION_SECRET) no servidor do financeiro");
	}
	const segredo = createHash("sha256")
		.update(`financeiro-sessao:${base ?? "desenvolvimento"}`)
		.digest("hex");
	armazem = createCookieSessionStorage<Sessao>({
		cookie: {
			name: "__financeiro",
			httpOnly: true,
			sameSite: "lax",
			path: "/",
			secure: process.env.NODE_ENV === "production",
			secrets: [segredo],
			maxAge: DIAS_DE_SESSAO * 24 * 60 * 60,
		},
	});
	return armazem;
}

/** O gerente logado, para loaders e actions (posto pelo middleware do layout). */
export const usuarioContexto = createContext<UsuarioFinanceiro>();

async function chamarEntrar(init: { metodo: "GET" | "POST"; busca?: string; corpo?: URLSearchParams }) {
	const base = urlDoPdv();
	const chave = process.env.PDV_API_KEY?.trim();
	if (!base || !chave) throw new Error("Falta configurar PDV_URL e PDV_API_KEY no servidor do financeiro");
	const r = await fetch(`${base}/api/financeiro/entrar${init.busca ?? ""}`, {
		method: init.metodo,
		headers: { authorization: `Bearer ${chave}` },
		body: init.corpo,
		signal: AbortSignal.timeout(20_000),
	});
	const dados = (await r.json().catch(() => null)) as
		| { ok: true; usuario?: UsuarioFinanceiro }
		| { ok: false; erro?: string }
		| null;
	return { status: r.status, dados };
}

/** Confere e-mail e senha no PDV. */
export async function entrarPeloPdv(
	email: string,
	senha: string,
): Promise<{ ok: true; usuario: UsuarioFinanceiro } | { ok: false; erro: string }> {
	try {
		const { status, dados } = await chamarEntrar({
			metodo: "POST",
			corpo: new URLSearchParams({ email, senha }),
		});
		if (dados?.ok && dados.usuario) return { ok: true, usuario: dados.usuario };
		if (dados && !dados.ok && dados.erro) return { ok: false, erro: dados.erro };
		if (status === 404) return { ok: false, erro: "O PDV ainda não tem o login do financeiro (atualize o PDV)" };
		return { ok: false, erro: `O PDV recusou o login (${status})` };
	} catch (e) {
		return { ok: false, erro: e instanceof Error && e.message.startsWith("Falta") ? e.message : "O PDV não respondeu; tente de novo" };
	}
}

/** Ainda é gerente ativo no PDV? `null` quando o PDV não respondeu (aí a sessão segue). */
async function aindaEhGerente(id: string): Promise<boolean | null> {
	try {
		const { status, dados } = await chamarEntrar({ metodo: "GET", busca: `?usuarioId=${encodeURIComponent(id)}` });
		if (status >= 500 || status === 404 || !dados) return null;
		return dados.ok === true;
	} catch {
		return null;
	}
}

export async function criarSessao(usuario: UsuarioFinanceiro, para: string) {
	const a = obterArmazem();
	const sessao = await a.getSession();
	sessao.set("usuario", usuario);
	sessao.set("conferidoEm", Date.now());
	return redirect(para, { headers: { "Set-Cookie": await a.commitSession(sessao) } });
}

export async function encerrarSessao(request: Request) {
	const a = obterArmazem();
	const sessao = await a.getSession(request.headers.get("Cookie"));
	return redirect("/entrar", { headers: { "Set-Cookie": await a.destroySession(sessao) } });
}

export async function usuarioDaSessao(request: Request) {
	const sessao = await obterArmazem().getSession(request.headers.get("Cookie"));
	return sessao.get("usuario") ?? null;
}

/** Só deixa voltar para um caminho deste site (nada de `//outro.site`). */
export function destinoSeguro(para: string | null) {
	return para && para.startsWith("/") && !para.startsWith("//") ? para : "/";
}

/**
 * Middleware do layout: sem sessão, vai para /entrar (e volta depois). Roda
 * antes de todo loader E action das telas, então um POST montado à mão também
 * é barrado.
 */
export async function exigirLogin(
	{ request, context }: { request: Request; context: { set: (c: typeof usuarioContexto, v: UsuarioFinanceiro) => void } },
	next: () => Promise<Response>,
) {
	const a = obterArmazem();
	const sessao = await a.getSession(request.headers.get("Cookie"));
	const usuario = sessao.get("usuario");
	const url = new URL(request.url);
	const voltar = `/entrar?para=${encodeURIComponent(url.pathname + url.search)}`;
	if (!usuario) throw redirect(voltar);

	let renovar = false;
	if (Date.now() - (sessao.get("conferidoEm") ?? 0) > RECONFERIR_A_CADA_MS) {
		const gerente = await aindaEhGerente(usuario.id);
		if (gerente === false) {
			throw redirect("/entrar?saiu=1", { headers: { "Set-Cookie": await a.destroySession(sessao) } });
		}
		if (gerente === true) {
			sessao.set("conferidoEm", Date.now());
			renovar = true;
		}
	}

	context.set(usuarioContexto, usuario);
	const resposta = await next();
	if (renovar) resposta.headers.append("Set-Cookie", await a.commitSession(sessao));
	return resposta;
}
