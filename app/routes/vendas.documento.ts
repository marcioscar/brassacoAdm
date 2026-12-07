import type { Route } from "./+types/vendas.documento";
import { documentoDoPdv } from "~/models/pdv.server";

/**
 * /vendas/:vendaId/documento?tipo=boleto|cupom|pix — o boleto (PDF), o cupom ou
 * o QR do Pix na entrega, buscados no PDV pela chave. Fica dentro do layout,
 * então só abre para quem entrou no financeiro.
 */
export async function loader({ params, request }: Route.LoaderArgs) {
	const url = new URL(request.url);
	const tipo = url.searchParams.get("tipo");
	if (tipo !== "boleto" && tipo !== "cupom" && tipo !== "pix") {
		return new Response("Documento desconhecido", { status: 400 });
	}
	const extra = new URLSearchParams();
	for (const nome of ["parcela", "via"]) {
		const v = url.searchParams.get(nome);
		if (v) extra.set(nome, v);
	}
	return documentoDoPdv(params.vendaId, tipo, extra);
}
