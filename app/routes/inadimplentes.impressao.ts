import type { Route } from "./+types/inadimplentes.impressao";
import { impressaoInadimplentesPdv } from "~/models/pdv.server";
import { usuarioContexto } from "~/models/sessao.server";

/**
 * /inadimplentes/impressao?loja= — a folha de impressão do PDV (por loja, do
 * maior devedor ao menor, com telefone), buscada pela chave. Dentro do layout,
 * então só para quem entrou; a folha é HTML puro, sem o menu.
 */
export async function loader({ request, context }: Route.LoaderArgs) {
	const loja = new URL(request.url).searchParams.get("loja") || null;
	return impressaoInadimplentesPdv(loja, context.get(usuarioContexto).nome);
}
