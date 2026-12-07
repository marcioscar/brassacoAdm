import { Outlet, useLoaderData, useMatches } from "react-router";
import type { Route } from "./+types/_layout";
import {
	SidebarInset,
	SidebarProvider,
	SidebarTrigger,
	useSidebar,
} from "~/components/ui/sidebar";
import { AppSidebar, tituloDaTela } from "~/components/app-sidebar";
import { MesAnoProvider } from "~/context/mes-ano-context";
import { obterMesAnoAtual } from "~/lib/mes-ano";
import { exigirLogin, usuarioContexto } from "~/models/sessao.server";

/** Toda tela do financeiro exige um gerente do PDV logado. */
export const middleware: Route.MiddlewareFunction[] = [exigirLogin];

export function loader({ context }: Route.LoaderArgs) {
	return { usuario: context.get(usuarioContexto) };
}

export default function Layout() {
	const { usuario } = useLoaderData<typeof loader>();
	return (
		<MesAnoProvider initialMesAno={obterMesAnoAtual()}>
			<SidebarProvider>
				<AppSidebar usuario={usuario} />
				<SidebarInset className='min-w-0'>
					<header className='sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur'>
						<SidebarTrigger className='-ml-1' title='Recolher/expandir menu (⌘B)' />
						<div className='h-5 w-px bg-border' />
						<Topo />
					</header>
					<div className='min-w-0 flex-1 overflow-auto bg-slate-100 p-4 md:p-6 dark:bg-background'>
						<Outlet />
					</div>
				</SidebarInset>
			</SidebarProvider>
		</MesAnoProvider>
	);
}

/** Onde estou: o logo (quando o menu está recolhido) e o nome da tela. */
function Topo() {
	const { state, isMobile } = useSidebar();
	const matches = useMatches();
	const tela = tituloDaTela(matches[matches.length - 1]?.pathname ?? "/");
	return (
		<span className='flex min-w-0 items-center gap-2 text-sm'>
			{state === "collapsed" || isMobile ? (
				<img src='/logo.png' alt='BrasSaco' className='h-6 w-auto object-contain' />
			) : null}
			<span className='text-muted-foreground'>Financeiro</span>
			{tela ? (
				<>
					<span className='text-muted-foreground/50'>/</span>
					<span className='truncate font-medium'>{tela}</span>
				</>
			) : null}
		</span>
	);
}
