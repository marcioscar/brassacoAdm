import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "~/components/ui/select";
import { cn } from "~/lib/utils";

const FORMAS = [
	{ id: "dinheiro", rotulo: "Dinheiro" },
	{ id: "pix", rotulo: "Pix" },
	{ id: "cartao", rotulo: "Cartão" },
];

type RespostaBaixa = { ok: true; baixa: string } | { ok: false; erro: string };

/**
 * "Recebido na loja" de um boleto/Pix na entrega do PDV, nas telas Contas a
 * receber e Inadimplentes. Posta `intencao=baixar` para a rota onde está; a rota
 * pede a baixa ao PDV, que cancela o boleto (ou tira o QR do ar) no Inter.
 */
export function BaixaPeloPdv({
	boleto,
	onFechar,
	onBaixado,
}: {
	boleto: { origem: string; id: string; valor: number };
	onFechar: () => void;
	/** Onde o boleto some da lista depois da baixa, a confirmação vai para fora. */
	onBaixado?: (mensagem: string) => void;
}) {
	const baixa = useFetcher<RespostaBaixa>();
	const enviando = baixa.state !== "idle";
	const resposta = baixa.state === "idle" ? baixa.data : undefined;
	const [forma, setForma] = useState("dinheiro");

	const avisado = useRef<unknown>(null);
	useEffect(() => {
		const dado = baixa.data;
		if (!dado?.ok || avisado.current === dado) return;
		avisado.current = dado;
		onBaixado?.(dado.baixa);
	}, [baixa.data, onBaixado]);

	return (
		<baixa.Form method='post' className='flex flex-wrap items-center gap-2 text-sm'>
			<input type='hidden' name='intencao' value='baixar' />
			<input type='hidden' name='origem' value={boleto.origem} />
			<input type='hidden' name='id' value={boleto.id} />
			<input type='hidden' name='forma' value={forma} />
			<span className='text-muted-foreground'>
				Cliente pagou por fora: o {boleto.origem === "pdv" ? "boleto/QR" : "boleto"} é cancelado no Inter para não ser pago de
				novo.
			</span>
			<Select value={forma} onValueChange={setForma}>
				<SelectTrigger size='sm' className='w-[120px]' aria-label='Como o cliente pagou'>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{FORMAS.map((f) => (
						<SelectItem key={f.id} value={f.id}>
							{f.rotulo}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Input
				name='valor'
				defaultValue={boleto.valor.toFixed(2).replace(".", ",")}
				inputMode='decimal'
				aria-label='Valor recebido'
				className='h-8 w-28 text-right font-mono'
			/>
			<Button type='submit' size='sm' disabled={enviando}>
				{enviando ? "Baixando no Inter…" : "Confirmar baixa"}
			</Button>
			<Button type='button' size='sm' variant='ghost' onClick={onFechar}>
				Voltar
			</Button>
			{resposta ? (
				<span className={cn("w-full", resposta.ok ? "font-medium text-emerald-700" : "text-red-600")} role='status'>
					{resposta.ok ? resposta.baixa : resposta.erro}
				</span>
			) : null}
		</baixa.Form>
	);
}
