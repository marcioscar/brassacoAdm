import type { Route } from "./+types/mcp";
import { atenderMcp, chaveMcpValida, mcpLigado } from "~/models/mcp.server";

/**
 * Conector MCP do financeiro (só leitura), fora do layout e do login do PDV:
 * a chave vai no caminho (`/mcp/<chave>`) ou no `Authorization: Bearer`.
 * Ver `app/models/mcp.server.ts`.
 */

function autorizado(request: Request, params: { chave?: string }) {
	const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
	return chaveMcpValida(params.chave ?? bearer);
}

/** Endereço público (atrás do proxy o request chega em http interno). */
function base(request: Request) {
	const url = new URL(request.url);
	const host = request.headers.get("x-forwarded-host") ?? url.host;
	const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
	return `${proto}://${host}`;
}

const naoAutorizado = () => Response.json({ erro: "não autorizado" }, { status: 401 });

// Sem sessão e sem notificações do servidor: não há stream (GET) para abrir.
export async function loader({ request, params }: Route.LoaderArgs) {
	if (!mcpLigado() || !autorizado(request, params)) return naoAutorizado();
	return new Response("Use POST (MCP streamable HTTP, sem sessão).", { status: 405, headers: { allow: "POST" } });
}

export async function action({ request, params }: Route.ActionArgs) {
	if (!mcpLigado() || !autorizado(request, params)) return naoAutorizado();
	if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
	let corpo: unknown;
	try {
		corpo = await request.json();
	} catch {
		return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } }, { status: 400 });
	}
	return atenderMcp(corpo, base(request));
}
