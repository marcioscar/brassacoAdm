import type { Route } from "./+types/contas_a_pagar";
import { DataTable } from "~/components/desp-table";
import { getColumns } from "~/components/columns-desp";
import { ContaAPagarSelectionDialog } from "~/components/conta-a-pagar-selection-dialog";
import {
	createContaAPagar,
	getContasAPagar,
	type FiltroContasAPagar,
	type StatusContasAPagar,
	updateDespesaPartial,
	deleteDespesa,
} from "~/models/despesas.server";
import { uploadReciboAndGetUrl } from "~/models/pocketbase.server";
import { jsonFieldUploadError } from "~/lib/upload-errors";
import { formatCurrencyBRL } from "~/lib/formatters";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Plus } from "lucide-react";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import {
	Field,
	FieldGroup,
	FieldLabel,
	FieldError,
} from "~/components/ui/field";
import { useFetcher, redirect, useSearchParams } from "react-router";
import { useState, useEffect, useRef } from "react";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "~/components/ui/combobox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { cn, parseLocalDate } from "~/lib/utils";
import { z } from "zod";
import { getFornecedores } from "~/models/fornecedor.server";
import { TituloPagina } from "~/components/pagina";

export function meta({}: Route.MetaArgs) {
	return [
		{ title: "Contas a Pagar" },
		{ name: "description", content: "Contas a Pagar" },
	];
}

const CONTAS = [
	"Revenda",
	"Servicos",
	"Impostos",
	"Pessoal",
	"Transporte",
	"Material Loja",
	"Despesas Financeiras",
	"Diversos",
] as const;

const TIPOS = ["fixo", "variavel"] as const;
const LOJAS = ["QI", "QNE", "NRT", "SDS"] as const;

const formSchema = z.object({
	conta: z.enum(CONTAS, {
		errorMap: () => ({ message: "Conta é obrigatória" }),
	}),
	valor: z.coerce.number().min(0, "Valor deve ser positivo"),
	descricao: z.string().min(1, "Descrição é obrigatória"),
	fornecedor: z.string().min(1, "Fornecedor é obrigatório"),
	tipo: z.enum(TIPOS, {
		errorMap: () => ({ message: "Tipo é obrigatório" }),
	}),
	data: z.coerce.date(),
	comprovante: z.string().optional(),
	loja: z.enum(LOJAS, {
		errorMap: () => ({ message: "Loja é obrigatória" }),
	}),
});

export async function action({ request }: Route.ActionArgs) {
	// Volta para a mesma lista (filtros de status/dia) depois de salvar
	const voltarParaLista = `/contas_a_pagar${new URL(request.url).search}`;
	const formData = await request.formData();
	const intent = formData.get("intent");

	if (intent === "delete") {
		const id = formData.get("id");
		if (typeof id === "string") {
			await deleteDespesa(id);
		}
		throw redirect(voltarParaLista);
	}

	if (intent === "edit") {
		const id = formData.get("id");
		if (typeof id !== "string") {
			return Response.json({ error: "ID inválido" }, { status: 400 });
		}
		const dataStr = formData.get("data");
		const data = dataStr ? parseLocalDate(String(dataStr)) : undefined;
		const pago = formData.get("pago") === "true";

		const dataPrefix = dataStr
			? String(dataStr).slice(0, 10)
			: new Date().toISOString().slice(0, 10);
		/** Envia o arquivo do campo, se veio um; nomes no mesmo padrão do cadastro. */
		async function enviarArquivo(campo: "comprovante" | "boleto") {
			const file = formData.get(campo);
			if (!(file instanceof File) || file.size === 0) return undefined;
			const buffer = Buffer.from(await file.arrayBuffer());
			const prefixo = campo === "boleto" ? "boleto-" : "";
			return uploadReciboAndGetUrl(buffer, `${prefixo}${dataPrefix}-${file.name}`);
		}

		let comprovanteUrl: string | undefined;
		let boletoUrl: string | undefined;
		try {
			boletoUrl = await enviarArquivo("boleto");
		} catch (error) {
			return jsonFieldUploadError("boleto", error);
		}
		try {
			comprovanteUrl = await enviarArquivo("comprovante");
		} catch (error) {
			return jsonFieldUploadError("comprovante", error);
		}

		await updateDespesaPartial(id, {
			conta: String(formData.get("conta") ?? ""),
			valor: Number(formData.get("valor")),
			descricao: String(formData.get("descricao") ?? ""),
			fornecedor: String(formData.get("fornecedor") ?? ""),
			tipo: String(formData.get("tipo") ?? ""),
			loja: String(formData.get("loja") ?? ""),
			pago,
			...(data && { data }),
			...(comprovanteUrl && { comprovante: comprovanteUrl }),
			...(boletoUrl && { boleto: boletoUrl }),
		});
		throw redirect(voltarParaLista);
	}

	// Create (sem intent)
	const data = Object.fromEntries(
		[...formData.entries()].filter(
			([k]) => k !== "boleto" && k !== "intent" && k !== "id",
		),
	);

	const validated = formSchema.safeParse(data);
	if (!validated.success) {
		return Response.json(
			{ errors: validated.error.flatten().fieldErrors },
			{ status: 400 },
		);
	}

	let boletoUrl: string | undefined;
	const file = formData.get("boleto");
	if (file instanceof File && file.size > 0) {
		try {
			const buffer = Buffer.from(await file.arrayBuffer());
			const dataDespesa = validated.data.data;
			const dataPrefix = new Date(dataDespesa).toISOString().slice(0, 10); // YYYY-MM-DD
			const nomeComData = `boleto-${dataPrefix}-${file.name}`;
			boletoUrl = await uploadReciboAndGetUrl(buffer, nomeComData);
		} catch (error) {
			return jsonFieldUploadError("boleto", error);
		}
	}

	try {
		await createContaAPagar({
			...validated.data,
			boleto: boletoUrl,
			pago: false,
		});
	} catch (error) {
		console.error("createContaAPagar:", error);
		return Response.json(
			{
				errors: {
					form: ["Não foi possível salvar a conta. Tente novamente."],
				},
			},
			{ status: 500 },
		);
	}
	throw redirect(voltarParaLista);
}

/** Carrega as contas a pagar */
export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url);
	const filtro: FiltroContasAPagar =
		url.searchParams.get("filtro") === "hoje" ? "hoje" : "todas";
	const status: StatusContasAPagar =
		url.searchParams.get("status") === "pagos" ? "pagos" : "abertos";
	const de = url.searchParams.get("de") ?? "";
	const ate = url.searchParams.get("ate") ?? "";
	const contasAPagar = await getContasAPagar({ filtro, status, de, ate });
	const getTimestampOrdenacao = (data: Date | null) =>
		data ? new Date(data).getTime() : Number.POSITIVE_INFINITY;
	// Abertos: o próximo vencimento primeiro. Pagos: o mais recente primeiro.
	const sentido = status === "pagos" ? -1 : 1;
	const contasAPagarOrdenadas = [...contasAPagar].sort(
		(a, b) =>
			sentido * (getTimestampOrdenacao(a.data) - getTimestampOrdenacao(b.data)),
	);
	const total = contasAPagar.reduce((soma, c) => soma + Number(c.valor || 0), 0);
	const fornecedores = await getFornecedores();
	return {
		contasAPagar: contasAPagarOrdenadas,
		fornecedores,
		filtro,
		status,
		de,
		ate,
		total,
	};
}
export default function ContasAPagar({ loaderData }: Route.ComponentProps) {
	const { contasAPagar, fornecedores, filtro, status, de, ate, total } =
		loaderData;
	const [searchParams, setSearchParams] = useSearchParams();
	const fetcher = useFetcher<{ errors?: Record<string, string[]> }>();
	const busy = fetcher.state !== "idle";
	const [conta, setConta] = useState("");
	const [tipo, setTipo] = useState("");
	const [loja, setLoja] = useState("");
	const [fornecedor, setFornecedor] = useState("");
	const [dialogOpen, setDialogOpen] = useState(false);
	const submittedRef = useRef(false);
	// Conferência só na tela: não grava no banco e zera ao recarregar
	const [conferidos, setConferidos] = useState<Set<string>>(new Set());

	function atualizarIntervalo(nome: "de" | "ate", valor: string) {
		const params = new URLSearchParams(searchParams);
		if (valor) params.set(nome, valor);
		else params.delete(nome);
		// Um intervalo de datas substitui o "Vence hoje"
		params.delete("filtro");
		setSearchParams(params);
	}

	function atualizarParametro(nome: string, valor: string, padrao: string) {
		const params = new URLSearchParams(searchParams);
		if (valor === padrao) params.delete(nome);
		else params.set(nome, valor);
		setSearchParams(params);
	}

	useEffect(() => {
		if (fetcher.state === "idle" && submittedRef.current) {
			submittedRef.current = false;
			if (!fetcher.data?.errors) {
				setDialogOpen(false);
				setConta("");
				setTipo("");
				setLoja("");
				setFornecedor("");
			}
		}
		if (fetcher.state === "submitting") {
			submittedRef.current = true;
		}
	}, [fetcher.state, fetcher.data?.errors]);

	return (
		<div className='mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4'>
			<div className='flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between'>
				<div className='flex flex-wrap items-center gap-4'>
					<TituloPagina titulo='Contas a pagar' descricao='Boletos e contas em aberto, por vencimento.' />
					<Select
						value={status}
						onValueChange={(v) => atualizarParametro("status", v, "abertos")}>
						<SelectTrigger className='w-[140px]'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value='abertos'>Em aberto</SelectItem>
							<SelectItem value='pagos'>Pagos</SelectItem>
						</SelectContent>
					</Select>
					<Select
						value={filtro}
						onValueChange={(v) => {
							const params = new URLSearchParams(searchParams);
							params.delete("de");
							params.delete("ate");
							if (v === "todas") params.delete("filtro");
							else params.set("filtro", v);
							setSearchParams(params);
						}}>
						<SelectTrigger className='w-[140px]'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value='hoje'>Vence hoje</SelectItem>
							<SelectItem value='todas'>Todas as datas</SelectItem>
						</SelectContent>
					</Select>
					<div className='flex items-center gap-2 text-sm'>
						<Input
							type='date'
							aria-label='Vencimento de'
							value={de}
							onChange={(e) => atualizarIntervalo("de", e.target.value)}
							className='w-[150px]'
						/>
						<span className='text-muted-foreground'>até</span>
						<Input
							type='date'
							aria-label='Vencimento até'
							value={ate}
							onChange={(e) => atualizarIntervalo("ate", e.target.value)}
							className='w-[150px]'
						/>
						{de || ate ? (
							<Button
								variant='ghost'
								size='sm'
								onClick={() => {
									const params = new URLSearchParams(searchParams);
									params.delete("de");
									params.delete("ate");
									setSearchParams(params);
								}}>
								Limpar
							</Button>
						) : null}
					</div>
					<span className='text-sm text-muted-foreground tabular-nums'>
						{contasAPagar.length} {contasAPagar.length === 1 ? "boleto" : "boletos"} ·{" "}
						{formatCurrencyBRL(total)}
					</span>
				</div>
				<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
					<DialogTrigger asChild>
						<Button variant='secondary'>
							<Plus className='size-4' />
							Nova Conta a Pagar
						</Button>
					</DialogTrigger>
					<DialogContent className='max-w-lg'>
						<div className={cn("flex flex-col gap-6")}>
							<DialogHeader>
								<DialogTitle>Nova Conta a Pagar</DialogTitle>
							</DialogHeader>
							{fetcher.data?.errors?.form?.[0] ? (
								<p className='text-destructive text-sm'>
									{fetcher.data.errors.form[0]}
								</p>
							) : null}
							<fetcher.Form
								method='post'
								encType='multipart/form-data'
								className='flex flex-col gap-6'>
								<FieldGroup className='grid grid-cols-2 gap-4'>
									<Field className='col-span-2'>
										<FieldLabel htmlFor='fornecedor'>Fornecedor</FieldLabel>
										<Combobox
											items={fornecedores.map((f) => f.nome ?? f.id)}
											value={fornecedor || null}
											onValueChange={(v) => setFornecedor(v ?? "")}>
											<ComboboxInput
												id='fornecedor'
												placeholder='Selecione o fornecedor'
												disabled={busy}
												className='w-full'
											/>
											<ComboboxContent>
												<ComboboxEmpty>
													Nenhum fornecedor encontrado.
												</ComboboxEmpty>
												<ComboboxList>
													{(item) => (
														<ComboboxItem key={item} value={item}>
															{item}
														</ComboboxItem>
													)}
												</ComboboxList>
											</ComboboxContent>
										</Combobox>
										<input type='hidden' name='fornecedor' value={fornecedor} />
										<FieldError
											errors={fetcher.data?.errors?.fornecedor?.map((m) => ({
												message: m,
											}))}
										/>
									</Field>
									<Field>
										<FieldLabel htmlFor='conta'>Conta</FieldLabel>
										<Select
											value={conta}
											onValueChange={setConta}
											disabled={busy}>
											<SelectTrigger id='conta' className='w-full'>
												<SelectValue placeholder='Selecione a conta' />
											</SelectTrigger>
											<SelectContent>
												{CONTAS.map((c) => (
													<SelectItem key={c} value={c}>
														{c}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<input type='hidden' name='conta' value={conta} />
										<FieldError
											errors={fetcher.data?.errors?.conta?.map((m) => ({
												message: m,
											}))}
										/>
									</Field>
									<Field>
										<FieldLabel htmlFor='data'>Data</FieldLabel>
										<Input
											id='data'
											name='data'
											type='date'
											defaultValue={new Date().toISOString().split("T")[0]}
											required
											disabled={busy}
										/>
										<FieldError
											errors={fetcher.data?.errors?.data?.map((m) => ({
												message: m,
											}))}
										/>
									</Field>
									<Field>
										<FieldLabel htmlFor='valor'>Valor</FieldLabel>
										<Input
											id='valor'
											name='valor'
											type='number'
											step='0.01'
											min='0'
											placeholder='0,00'
											required
											disabled={busy}
										/>
										<FieldError
											errors={fetcher.data?.errors?.valor?.map((m) => ({
												message: m,
											}))}
										/>
									</Field>
									<Field>
										<FieldLabel htmlFor='descricao'>Descrição</FieldLabel>
										<Input
											id='descricao'
											name='descricao'
											placeholder='Descrição da despesa'
											required
											disabled={busy}
										/>
										<FieldError
											errors={fetcher.data?.errors?.descricao?.map((m) => ({
												message: m,
											}))}
										/>
									</Field>

									<Field>
										<FieldLabel htmlFor='tipo'>Tipo</FieldLabel>
										<Select
											value={tipo}
											onValueChange={setTipo}
											disabled={busy}>
											<SelectTrigger id='tipo' className='w-full'>
												<SelectValue placeholder='Selecione o tipo' />
											</SelectTrigger>
											<SelectContent>
												{TIPOS.map((t) => (
													<SelectItem key={t} value={t}>
														{t}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<input type='hidden' name='tipo' value={tipo} />
										<FieldError
											errors={fetcher.data?.errors?.tipo?.map((m) => ({
												message: m,
											}))}
										/>
									</Field>
									<Field>
										<FieldLabel htmlFor='loja'>Loja</FieldLabel>
										<Select
											value={loja}
											onValueChange={setLoja}
											disabled={busy}>
											<SelectTrigger id='loja' className='w-full'>
												<SelectValue placeholder='Selecione a loja' />
											</SelectTrigger>
											<SelectContent>
												{LOJAS.map((l) => (
													<SelectItem key={l} value={l}>
														{l}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<input type='hidden' name='loja' value={loja} />
										<FieldError
											errors={fetcher.data?.errors?.loja?.map((m) => ({
												message: m,
											}))}
										/>
									</Field>

									<Field className='col-span-2'>
										<FieldLabel htmlFor='boleto'>Boleto</FieldLabel>
										<Input
											id='boleto'
											name='boleto'
											type='file'
											accept='.pdf,.jpg,.jpeg,.png,.webp'
											disabled={busy}
											className='cursor-pointer'
										/>
										<p className='text-muted-foreground mt-1 text-xs'>
											PDF ou imagem (opcional)
										</p>
										<FieldError
											errors={fetcher.data?.errors?.boleto?.map((m) => ({
												message: m,
											}))}
										/>
									</Field>

									<Field className='col-span-2'>
										<DialogFooter className='sm:justify-end'>
											<DialogClose asChild>
												<Button type='button' variant='outline' disabled={busy}>
													Cancelar
												</Button>
											</DialogClose>
											<Button type='submit' disabled={busy}>
												{busy ? "Salvando..." : "Salvar"}
											</Button>
										</DialogFooter>
									</Field>
								</FieldGroup>
							</fetcher.Form>
						</div>
					</DialogContent>
				</Dialog>
			</div>
			<DataTable
				columns={getColumns({
						variant: "contas_a_pagar",
						enableSelection: true,
						conferidos,
						onToggleConferido: (id, marcado) =>
							setConferidos((atual) => {
								const novo = new Set(atual);
								if (marcado) novo.add(id);
								else novo.delete(id);
								return novo;
							}),
					})}
				data={contasAPagar}
				enableRowSelection
				selectionPlacement='toolbar-multi-only'
				selectionActions={(selected, { clearSelection }) => (
					<ContaAPagarSelectionDialog
						selectedRows={selected}
						fornecedores={fornecedores}
						clearSelection={clearSelection}
					/>
				)}
			/>
		</div>
	);
}
