import type { Route } from "./+types/contas_a_receber.impressao";
import { impressaoRecebiveisPdv } from "~/models/pdv.server";
import { usuarioContexto } from "~/models/sessao.server";

/**
 * /contas_a_receber/impressao?<filtro da tela> — a folha de conferência da
 * gaveta de boletos do PDV, buscada pela chave. Dentro do layout, então só
 * para quem entrou.
 */
export async function loader({ request, context }: Route.LoaderArgs) {
	return impressaoRecebiveisPdv(new URL(request.url).searchParams, context.get(usuarioContexto).nome);
}
