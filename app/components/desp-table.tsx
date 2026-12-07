import {
	type ColumnDef,
	flexRender,
	getCoreRowModel,
	getPaginationRowModel,
	useReactTable,
	type SortingState,
	getSortedRowModel,
	getFilteredRowModel,
	type RowSelectionState,
} from "@tanstack/react-table";

import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";

import { Button } from "~/components/ui/button";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { useCallback, useState } from "react";
import { Input } from "~/components/ui/input";
import { filtrarPorQualquerCampo } from "~/lib/busca-tabela";

export type SelectionTableUtils = { clearSelection: () => void };

interface DataTableProps<TData, TValue> {
	columns: ColumnDef<TData, TValue>[];
	data: TData[];
	enableRowSelection?: boolean;
	getRowId?: (row: TData) => string;
	selectionActions?: (
		selectedRows: TData[],
		utils: SelectionTableUtils,
	) => React.ReactNode;
	/** toolbar: barra sempre que houver seleção; toolbar-multi-only: barra só com 2+ linhas (1 linha: ações fora da barra, ex.: diálogo) */
	selectionPlacement?: "toolbar" | "toolbar-multi-only";
	filterExtra?: React.ReactNode;
	/** Busca em todas as colunas (ver `filtrarPorQualquerCampo`). Desligue quando a tela já tem busca própria. */
	enableSearch?: boolean;
	searchPlaceholder?: string;
}

export function DataTable<TData extends { id?: string }, TValue>({
	columns,
	data,
	enableRowSelection = false,
	getRowId = (row) => (row as { id: string }).id,
	selectionActions,
	selectionPlacement = "toolbar",
	filterExtra,
	enableSearch = true,
	searchPlaceholder = "Buscar em qualquer campo...",
}: DataTableProps<TData, TValue>) {
	const [sorting, setSorting] = useState<SortingState>([]);
	const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
	const [globalFilter, setGlobalFilter] = useState("");

	const clearSelection = useCallback(() => setRowSelection({}), []);

	const table = useReactTable({
		data,
		columns,
		getRowId,
		initialState: { pagination: { pageSize: 12 } },
		getCoreRowModel: getCoreRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		onSortingChange: setSorting,
		getSortedRowModel: getSortedRowModel(),
		getFilteredRowModel: getFilteredRowModel(),
		onGlobalFilterChange: setGlobalFilter,
		globalFilterFn: filtrarPorQualquerCampo,
		// O padrão só deixa filtrar colunas de texto/número; a busca é da linha toda.
		getColumnCanGlobalFilter: () => true,
		onRowSelectionChange: setRowSelection,
		enableRowSelection,
		state: {
			sorting,
			rowSelection,
			globalFilter,
		},
	});

	const selectedRows = table.getFilteredSelectedRowModel().rows.map((r) => r.original);
	const hasSelection = selectedRows.length > 0;
	const selectionUtils: SelectionTableUtils = { clearSelection };
	const toolbarContent =
		hasSelection && selectionActions
			? selectionActions(selectedRows, selectionUtils)
			: null;
	const showToolbar =
		hasSelection &&
		(selectionPlacement === "toolbar" ||
			(selectionPlacement === "toolbar-multi-only" && selectedRows.length > 1));
	const showFloatingSelection =
		hasSelection &&
		selectionPlacement === "toolbar-multi-only" &&
		selectedRows.length === 1;

	return (
		<div className="flex w-full min-w-0 max-w-full flex-col gap-3">
			{showToolbar && (
				<div className="flex items-center gap-4 rounded-lg border bg-muted/50 px-4 py-3">
					<span className="text-sm font-medium">
						{selectedRows.length} linha(s) selecionada(s)
					</span>
					{selectionPlacement === "toolbar" || selectedRows.length > 1
						? toolbarContent
						: null}
				</div>
			)}
			{showFloatingSelection && toolbarContent}
			{enableSearch || filterExtra ? (
				<div className="flex flex-wrap items-center gap-2">
					{enableSearch ? (
						<Input
							type="search"
							placeholder={searchPlaceholder}
							value={globalFilter}
							onChange={(event) => {
								setGlobalFilter(event.target.value);
								table.setPageIndex(0);
							}}
							className="max-w-sm bg-background"
						/>
					) : null}
					{filterExtra}
				</div>
			) : null}
			<div className="max-w-full overflow-hidden rounded-lg border bg-card shadow-xs">
				<div className="overflow-x-auto">
				<Table>
					<TableHeader className="bg-muted">
						{table.getHeaderGroups().map((headerGroup) => (
							<TableRow key={headerGroup.id}>
								{headerGroup.headers.map((header) => (
									<TableHead key={header.id}>
										{header.isPlaceholder
											? null
											: flexRender(
													header.column.columnDef.header,
													header.getContext(),
												)}
									</TableHead>
								))}
							</TableRow>
						))}
					</TableHeader>
					<TableBody>
						{table.getRowModel().rows?.length ? (
							table.getRowModel().rows.map((row) => (
								<TableRow
									key={row.id}
									data-state={row.getIsSelected() && "selected"}>
									{row.getVisibleCells().map((cell) => (
										<TableCell key={cell.id}>
											{flexRender(
												cell.column.columnDef.cell,
												cell.getContext(),
											)}
										</TableCell>
									))}
								</TableRow>
							))
						) : (
							<TableRow>
								<TableCell
									colSpan={columns.length}
									className="h-24 text-center">
									Nenhum resultado.
								</TableCell>
							</TableRow>
						)}
					</TableBody>
				</Table>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm text-muted-foreground">
					<span>
						{table.getFilteredRowModel().rows.length}{" "}
						{table.getFilteredRowModel().rows.length === 1 ? "registro" : "registros"}
					</span>
					<div className="flex items-center gap-2">
						<span className="mr-2 font-medium text-foreground">
							Página {table.getState().pagination.pageIndex + 1} de {Math.max(1, table.getPageCount())}
						</span>
						<Button variant="outline" size="icon" className="hidden size-8 lg:flex" onClick={() => table.setPageIndex(0)} disabled={!table.getCanPreviousPage()} aria-label="Primeira página">
							<ChevronsLeft />
						</Button>
						<Button variant="outline" size="icon" className="size-8" onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()} aria-label="Página anterior">
							<ChevronLeft />
						</Button>
						<Button variant="outline" size="icon" className="size-8" onClick={() => table.nextPage()} disabled={!table.getCanNextPage()} aria-label="Próxima página">
							<ChevronRight />
						</Button>
						<Button variant="outline" size="icon" className="hidden size-8 lg:flex" onClick={() => table.setPageIndex(table.getPageCount() - 1)} disabled={!table.getCanNextPage()} aria-label="Última página">
							<ChevronsRight />
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
