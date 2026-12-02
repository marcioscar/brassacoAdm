import type { Route } from "./+types/api.alerta-vencimentos";
import { getVencimentosDoDia } from "~/models/despesas.server";
import { enviarTelegram } from "~/models/telegram.server";
import { formatarDiaVencimento } from "~/lib/mes-ano";

/**
 * Envia no Telegram os títulos que vencem hoje (sáb → seg no fim de semana).
 * Chamar 1x por dia (cron/n8n): GET /api/alerta-vencimentos?token=ALERTA_TOKEN
 * `&sempre=1` envia mesmo quando não há vencimentos.
 */
export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url);
	const esperado = process.env.ALERTA_TOKEN;
	const recebido =
		url.searchParams.get("token") ??
		request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
	if (!esperado || recebido !== esperado) {
		return Response.json({ ok: false, erro: "não autorizado" }, { status: 401 });
	}

	const { de, ate, itens, total } = await getVencimentosDoDia();
	const sempre = url.searchParams.get("sempre") === "1";
	if (itens.length === 0 && !sempre) {
		return Response.json({ ok: true, enviado: false, itens: 0 });
	}

	try {
		await enviarTelegram(montarMensagem(de, ate, itens, total));
	} catch (e) {
		const erro = e instanceof Error ? e.message : String(e);
		return Response.json({ ok: false, erro }, { status: 502 });
	}
	return Response.json({ ok: true, enviado: true, itens: itens.length, total });
}

const brl = (v: number) =>
	new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);

const esc = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function montarMensagem(
	de: string,
	ate: string,
	itens: Awaited<ReturnType<typeof getVencimentosDoDia>>["itens"],
	total: number,
) {
	const periodo =
		de === ate
			? `hoje (${formatarDiaVencimento(de)})`
			: `de ${formatarDiaVencimento(de)} a ${formatarDiaVencimento(ate)}`;

	if (itens.length === 0) {
		return `✅ <b>Brassaco</b> — nenhum boleto vencendo ${periodo}.`;
	}

	const linhas = itens.map((i) => {
		const dia = de !== ate && i.data ? `${formatarDiaVencimento(i.data)} · ` : "";
		const nome = esc(i.fornecedor || i.descricao || "—");
		const extras = [i.fornecedor ? i.descricao : null, i.loja]
			.filter(Boolean)
			.map((x) => esc(String(x)))
			.join(" · ");
		return `• ${dia}${nome}${extras ? ` <i>(${extras})</i>` : ""} — <b>${brl(i.valor)}</b>`;
	});

	return [
		`⏰ <b>Brassaco — vencimentos ${periodo}</b>`,
		"",
		...linhas,
		"",
		`<b>Total: ${brl(total)}</b> (${itens.length} ${itens.length === 1 ? "título" : "títulos"})`,
	].join("\n");
}
