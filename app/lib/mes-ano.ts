export type MesAno = { mes: number; ano: number };

const TZ_BR = "America/Sao_Paulo";

/**
 * Mês/ano do campo `data` como dia civil gravado em UTC meia-noite (ex.: input type="date" → `2026-04-01T00:00:00.000Z`).
 * Usa getUTC* — não converter o instante para São Paulo, senão 01/04 UTC vira 31/03 no Brasil e some do mês certo.
 */
export function obterMesAnoDaDataCivilUTC(
	data: Date | string | null,
): MesAno | null {
	if (data == null) return null;
	const d = data instanceof Date ? data : new Date(data);
	if (Number.isNaN(d.getTime())) return null;
	return { mes: d.getUTCMonth() + 1, ano: d.getUTCFullYear() };
}

export function isMesmoMesAnoDataCivilUTC(
	data: Date | string | null,
	mes: number,
	ano: number,
): boolean {
	const m = obterMesAnoDaDataCivilUTC(data);
	return m != null && m.mes === mes && m.ano === ano;
}

export function obterMesAnoAtual(): MesAno {
	const agora = new Date();
	const formatter = new Intl.DateTimeFormat("en-CA", {
		timeZone: TZ_BR,
		year: "numeric",
		month: "2-digit",
	});
	const parts = formatter.formatToParts(agora);
	const ano = Number(parts.find((part) => part.type === "year")?.value);
	const mes = Number(parts.find((part) => part.type === "month")?.value);
	return { mes, ano };
}

/**
 * Hoje no Brasil como dia civil em UTC meia-noite — o mesmo formato do campo
 * `data` gravado pelo `<input type="date">`, para comparar direto com ele.
 */
export function obterHojeDataCivilUTC(): Date {
	const hoje = new Date().toLocaleDateString("en-CA", { timeZone: TZ_BR }); // YYYY-MM-DD
	const [y, m, d] = hoje.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d));
}

export function obterMesAnoAnterior({ mes, ano }: MesAno): MesAno {
	if (mes === 1) {
		return { mes: 12, ano: ano - 1 };
	}
	return { mes: mes - 1, ano };
}

/** Rótulo para “saldo no 1º dia do mês” (ex.: 1º fev. de 2026). */
export function formatarDia1Mes(mes: number, ano: number) {
	const mesFmt = new Date(Date.UTC(ano, mes - 1, 1)).toLocaleDateString(
		"pt-BR",
		{ month: "short", timeZone: "UTC" },
	);
	return `1º ${mesFmt} de ${ano}`;
}

export function formatarMesAno(mes: number, ano: number) {
	const mesComZero = String(mes).padStart(2, "0");
	return `${mesComZero}/${ano}`;
}

export function parseMesAnoValue(value: string) {
	const match = value.match(/^(0?[1-9]|1[0-2])[\/-](\d{4})$/);
	if (!match) {
		return null;
	}
	return { mes: Number(match[1]), ano: Number(match[2]) };
}

/**
 * Dias de vencimento a destacar na home, como datas civis `YYYY-MM-DD`
 * (inclusivas). Em dia útil (ter–sex) é só hoje. No fim de semana e na
 * segunda é sáb → seg: boleto que vence no sábado ou domingo pode ser pago
 * na segunda sem juros, então os três dias se pagam juntos.
 */
export function obterJanelaVencimentos(): { de: string; ate: string } {
	const hoje = obterHojeDataCivilUTC();
	const diaSemana = hoje.getUTCDay(); // 0 = dom, 1 = seg, 6 = sáb
	const deslocar = (dias: number) => {
		const d = new Date(hoje);
		d.setUTCDate(d.getUTCDate() + dias);
		return d.toISOString().slice(0, 10);
	};
	if (diaSemana === 6) return { de: deslocar(0), ate: deslocar(2) };
	if (diaSemana === 0) return { de: deslocar(-1), ate: deslocar(1) };
	if (diaSemana === 1) return { de: deslocar(-2), ate: deslocar(0) };
	return { de: deslocar(0), ate: deslocar(0) };
}

const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** `2026-12-05` → `sáb 05/12` (data civil, sem fuso). */
export function formatarDiaVencimento(iso: string) {
	const [y, m, d] = iso.split("-").map(Number);
	const dia = DIAS_SEMANA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
	return `${dia} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

/** Data civil (UTC meia-noite) → `YYYY-MM-DD`. */
export function dataCivilISO(data: Date): string {
	return data.toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` → data civil em UTC meia-noite (null se inválida). */
export function parseDataCivilISO(valor: string | null | undefined): Date | null {
	if (!valor || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
	const d = new Date(`${valor}T00:00:00.000Z`);
	return Number.isNaN(d.getTime()) ? null : d;
}

/** Soma dias a uma data civil (UTC meia-noite), sem mexer no fuso. */
export function somarDiasCivil(data: Date, dias: number): Date {
	const d = new Date(data);
	d.setUTCDate(d.getUTCDate() + dias);
	return d;
}

/** Dia civil no Brasil de um instante qualquer (ex.: `criadaEm` de uma venda), em UTC meia-noite. */
export function dataCivilBrasil(instante: Date): Date {
	const s = instante.toLocaleDateString("en-CA", { timeZone: TZ_BR });
	return new Date(`${s}T00:00:00.000Z`);
}

/** Hora atual (0–23) em São Paulo. */
export function obterHoraBrasil(): number {
	return Number(
		new Intl.DateTimeFormat("en-GB", { timeZone: TZ_BR, hour: "2-digit", hour12: false }).format(new Date()),
	);
}
