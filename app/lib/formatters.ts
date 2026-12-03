const currencyFormatterBRL = new Intl.NumberFormat("pt-BR", {
	style: "currency",
	currency: "BRL",
});

export function formatCurrencyBRL(value: number) {
	return currencyFormatterBRL.format(value);
}

/** Aceita "1.234,56", "1234,56" ou "1234.56". */
export function parseValorBR(texto: string) {
	const t = texto.trim().replace(/[R$\s]/g, "");
	if (!t) return Number.NaN;
	const normalizado = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
	return Number(normalizado);
}
