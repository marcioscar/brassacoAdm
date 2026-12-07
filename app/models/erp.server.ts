import { db } from "~/db.server";

/**
 * Leitura das coleções do ERP/PDV (`vendas`, `cobrancas`…), que este app só lê.
 * Elas não estão no schema do Prisma: vão por `$runCommandRaw`, que devolve as
 * datas em Extended JSON.
 */

export type DataBruta = Date | string | { $date: string | { $numberLong: string } } | null | undefined;

export function lerData(v: DataBruta): Date | null {
	if (v == null) return null;
	if (v instanceof Date) return v;
	if (typeof v === "string") return new Date(v);
	const d = v.$date;
	return new Date(typeof d === "string" ? d : Number(d.$numberLong));
}

export async function consultar<T>(colecao: string, pipeline: unknown[]): Promise<T[]> {
	const r = (await db.$runCommandRaw({
		aggregate: colecao,
		pipeline,
		// Sem batchSize o Mongo devolve só os 101 primeiros documentos no primeiro lote.
		cursor: { batchSize: 1_000_000 },
		// biome-ignore lint: o tipo do Prisma não aceita o pipeline genérico.
	} as any)) as unknown as { cursor: { firstBatch: T[] } };
	return r.cursor.firstBatch;
}

export function dataMongo(d: Date) {
	return { $date: d.toISOString() };
}
