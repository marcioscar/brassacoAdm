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
function origemDaReceita(r: Receita): { rotulo: string; titulo: string } | null {
	if (r.origem_stone) return { rotulo: "Stone", titulo: "Confirmada na Conciliação (depósitos da Stone)" };
	if (r.origem_inter) return { rotulo: "Inter", titulo: "Confirmada na Conciliação (extrato do Inter)" };
	if (r.origem_caixa)
		return r.caixa_ajustado
			? { rotulo: "Caixa · ajustada", titulo: "Confirmada na tela Caixa, com valor ajustado à mão" }
			: { rotulo: "Caixa", titulo: "Confirmada na tela Caixa (fechamento do PDV)" };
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
							<Badge variant='secondary' title={origem.titulo}>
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
