import { db } from "~/db.server";
import { dataCivilISO, parseDataCivilISO } from "~/lib/mes-ano";

/** Saldos informados pelo usuário (bancos e dinheiro em caixa): ponto de partida do fluxo. */
export type Saldo = { conta: string; valor: number; data: string };

export async function getSaldos(): Promise<Saldo[]> {
	const saldos = await db.saldos.findMany({ orderBy: { conta: "asc" } });
	return saldos.map((s) => ({ conta: s.conta, valor: s.valor, data: dataCivilISO(s.data) }));
}

/** Substitui a lista inteira de saldos pelo que veio da tela. */
export async function salvarSaldos(lista: Saldo[]) {
	const validos = lista.flatMap((s) => {
		const conta = s.conta.trim();
		const data = parseDataCivilISO(s.data);
		return conta && data && Number.isFinite(s.valor) ? [{ conta, valor: s.valor, data, atualizadoEm: new Date() }] : [];
	});
	await db.saldos.deleteMany({});
	if (validos.length) await db.saldos.createMany({ data: validos });
}
