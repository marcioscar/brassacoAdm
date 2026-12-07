import { data, Form, redirect, useNavigation, useSearchParams } from "react-router";
import { AlertCircle, LogIn } from "lucide-react";
import type { Route } from "./+types/entrar";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { criarSessao, destinoSeguro, entrarPeloPdv, usuarioDaSessao } from "~/models/sessao.server";

export function meta() {
	return [{ title: "Entrar · BrasSaco Financeiro" }];
}

export async function loader({ request }: Route.LoaderArgs) {
	if (await usuarioDaSessao(request)) {
		throw redirect(destinoSeguro(new URL(request.url).searchParams.get("para")));
	}
	return null;
}

export async function action({ request }: Route.ActionArgs) {
	const form = await request.formData();
	const email = String(form.get("email") ?? "").trim();
	const senha = String(form.get("senha") ?? "");
	if (!email || !senha) return data({ erro: "Informe o e-mail e a senha", email }, { status: 400 });

	const r = await entrarPeloPdv(email, senha);
	if (!r.ok) return data({ erro: r.erro, email }, { status: 401 });
	return criarSessao(r.usuario, destinoSeguro(String(form.get("para") ?? "")));
}

export default function Entrar({ actionData }: Route.ComponentProps) {
	const [params] = useSearchParams();
	const entrando = useNavigation().state !== "idle";
	const saiu = params.get("saiu") === "1";

	return (
		<main className='flex min-h-svh items-center justify-center bg-muted/30 p-4'>
			<div className='w-full max-w-sm'>
				<div className='mb-6 flex flex-col items-center gap-2 text-center'>
					<img src='/logo.png' alt='BrasSaco' className='h-10 w-auto' />
					<p className='text-sm text-muted-foreground'>Financeiro · entre com o seu login do PDV</p>
				</div>
				<Card className='shadow-xs'>
					<CardContent>
						<Form method='post' className='flex flex-col gap-4'>
							<input type='hidden' name='para' value={params.get("para") ?? "/"} />
							<label className='flex flex-col gap-1.5'>
								<span className='text-sm font-medium'>E-mail</span>
								<Input
									name='email'
									type='email'
									autoComplete='username'
									required
									autoFocus
									defaultValue={actionData?.email ?? ""}
								/>
							</label>
							<label className='flex flex-col gap-1.5'>
								<span className='text-sm font-medium'>Senha</span>
								<Input name='senha' type='password' autoComplete='current-password' required />
							</label>
							{actionData?.erro || saiu ? (
								<p className='flex items-start gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/30'>
									<AlertCircle className='mt-0.5 size-4 shrink-0' />
									{actionData?.erro ?? "Seu acesso de gerente no PDV mudou. Entre de novo."}
								</p>
							) : null}
							<Button type='submit' disabled={entrando}>
								<LogIn className='size-4' /> {entrando ? "Entrando…" : "Entrar"}
							</Button>
						</Form>
					</CardContent>
				</Card>
				<p className='mt-4 text-center text-xs text-muted-foreground'>Só gerentes do PDV têm acesso.</p>
			</div>
		</main>
	);
}
