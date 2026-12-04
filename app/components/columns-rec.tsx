"use client";

import { ArrowUpDown } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Badge } from "~/components/ui/badge";

export type Receita = {
	id: string;
	conta: string | null;
	valor: number | null;
	descricao: string | null;
	loja: string | null;
	data: Date | null;
	/** Marcadores das receitas lançadas pela conciliação (ausentes nas digitadas). */
	origem_caixa?: string | null;
	origem_stone?: string | null;
	origem_inter?: string | null;
	caixa_ajustado?: boolean | null;
};

/** De onde veio a receita, quando não foi digitada: rótulo e explicação. */
const CORES_ORIGEM = {
	stone: "border-emerald-200 bg-emerald-100 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
	inter: "border-orange-200 bg-orange-100 text-orange-800 dark:border-orange-800 dark:bg-orange-950 dark:text-orange-300",
	caixa: "border-sky-200 bg-sky-100 text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300",
	ajustada: "border-amber-200 bg-amber-100 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300",
} as const;

function origemDaReceita(r: Receita): { rotulo: string; titulo: string; cor: string } | null {
	if (r.origem_stone)
		return { rotulo: "Stone", titulo: "Confirmada na Conciliação (depósitos da Stone)", cor: CORES_ORIGEM.stone };
	if (r.origem_inter)
		return { rotulo: "Inter", titulo: "Confirmada na Conciliação (extrato do Inter)", cor: CORES_ORIGEM.inter };
	if (r.origem_caixa)
		return r.caixa_ajustado
			? { rotulo: "Caixa · ajustada", titulo: "Confirmada na tela Caixa, com valor ajustado à mão", cor: CORES_ORIGEM.ajustada }
			: { rotulo: "Caixa", titulo: "Confirmada na tela Caixa (fechamento do PDV)", cor: CORES_ORIGEM.caixa };
	return null;
}

export type ReceitaTableOptions = {
	variant: "receitas";
	enableSelection?: boolean;
};

export function getColumns(
	options?: ReceitaTableOptions,
): ColumnDef<Receita>[] {
	const columns: ColumnDef<Receita>[] = [];

	if (options?.enableSelection) {
		columns.push({
			id: "select",
			header: ({ table }) => (
				<Checkbox
					checked={
						table.getIsAllPageRowsSelected() ||
						(table.getIsSomePageRowsSelected() && "indeterminate")
					}
					onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
					aria-label='Selecionar todas'
				/>
			),
			cell: ({ row }) => (
				<Checkbox
					checked={row.getIsSelected()}
					onCheckedChange={(value) => row.toggleSelected(!!value)}
					aria-label='Selecionar linha'
				/>
			),
			enableSorting: false,
			enableHiding: false,
		});
	}

	columns.push(
		{ accessorKey: "conta", header: "Conta" },
		{ accessorKey: "loja", header: "Loja" },
		{
			accessorKey: "valor",
			header: () => <div className='text-right'>Valor</div>,
			cell: ({ row }) => {
				const valor = row.getValue("valor") as number | null;
				if (valor == null) return <div className='text-right'>—</div>;
				return (
					<div className='text-right'>
						{new Intl.NumberFormat("pt-BR", {
							style: "currency",
							currency: "BRL",
						}).format(valor)}
					</div>
				);
			},
		},
		{
			accessorKey: "descricao",
			header: ({ column }) => (
				<Button
					variant='ghost'
					onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}>
					Descrição
					<ArrowUpDown className='ml-2 size-4' />
				</Button>
			),
			cell: ({ row }) => {
				const origem = origemDaReceita(row.original);
				return (
					<span className='inline-flex items-center gap-2'>
						{row.original.descricao}
						{origem ? (
							<Badge variant='outline' className={origem.cor} title={origem.titulo}>
								{origem.rotulo}
							</Badge>
						) : null}
					</span>
				);
			},
		},
		{
			accessorKey: "data",
			header: "Data",
			cell: ({ row }) => {
				const data = row.getValue("data") as Date | null;
				if (data == null) return "—";
				return new Intl.DateTimeFormat("pt-BR", {
					day: "2-digit",
					month: "2-digit",
					year: "numeric",
					timeZone: "UTC",
				}).format(new Date(data));
			},
		},
	);

	return columns;
}
