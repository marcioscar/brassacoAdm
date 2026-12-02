/**
 * Envio de mensagens por bot do Telegram.
 * Env: TELEGRAM_BOT_TOKEN (do @BotFather) e TELEGRAM_CHAT_ID (um ou mais, separados por vírgula).
 */
export async function enviarTelegram(texto: string) {
	const token = process.env.TELEGRAM_BOT_TOKEN;
	const chatIds = (process.env.TELEGRAM_CHAT_ID ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (!token || chatIds.length === 0) {
		throw new Error("TELEGRAM_BOT_TOKEN ou TELEGRAM_CHAT_ID não configurado");
	}

	for (const chatId of chatIds) {
		const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				chat_id: chatId,
				text: texto,
				parse_mode: "HTML",
				disable_web_page_preview: true,
			}),
		});
		if (!res.ok) {
			throw new Error(`Telegram ${res.status}: ${await res.text()}`);
		}
	}
}
