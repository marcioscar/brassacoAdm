import { useEffect, useState } from "react";
import { Form, Link, useLocation, useMatches } from "react-router";
import {
	BanknoteArrowUp,
	BanknoteArrowDown,
	ShoppingCart,
	HandCoins,
	Home,
	ChartColumn,
	Users,
	ChartNoAxesCombined,
	Wallet,
	ListChecks,
	WalletCards,
	UserX,
	Receipt,
	LogOut,
	ChevronRight,
	type LucideIcon,
} from "lucide-react";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
	SidebarFooter,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarRail,
	useSidebar,
} from "~/components/ui/sidebar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "~/components/ui/collapsible";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import type { MesAno } from "~/lib/mes-ano";
import { formatarMesAno, parseMesAnoValue } from "~/lib/mes-ano";
import { useMesAnoContext } from "~/context/mes-ano-context";

type ItemMenu = { titulo: string; url: string; icone: LucideIcon; cor: string };

const GRUPOS: { titulo: string; itens: ItemMenu[] }[] = [
	{
		titulo: "Visão geral",
		itens: [{ titulo: "Resumo", url: "/", icone: ChartColumn, cor: "text-blue-700 dark:text-blue-400" }],
	},
	{
		titulo: "Lançamentos",
		itens: [
			{ titulo: "Receitas", url: "/receitas", icone: BanknoteArrowUp, cor: "text-blue-600" },
			{ titulo: "Despesas", url: "/despesas", icone: BanknoteArrowDown, cor: "text-red-600" },
			{ titulo: "Compras", url: "/compras", icone: ShoppingCart, cor: "text-emerald-600" },
			{ titulo: "Contas a pagar", url: "/contas_a_pagar", icone: HandCoins, cor: "text-amber-600" },
			{ titulo: "Folha", url: "/folha", icone: Users, cor: "text-teal-600" },
		],
	},
	{
		titulo: "Vendas (PDV)",
		itens: [
			{ titulo: "Vendas", url: "/vendas", icone: Receipt, cor: "text-emerald-600" },
			{ titulo: "Contas a receber", url: "/contas_a_receber", icone: WalletCards, cor: "text-blue-600" },
			{ titulo: "Inadimplentes", url: "/inadimplentes", icone: UserX, cor: "text-red-600" },
		],
	},
	{
		titulo: "Caixa e bancos",
		itens: [
			{ titulo: "Fluxo de caixa", url: "/fluxo_caixa", icone: ChartNoAxesCombined, cor: "text-indigo-600" },
			{ titulo: "Caixa", url: "/caixa", icone: Wallet, cor: "text-emerald-600" },
			{ titulo: "Conciliação", url: "/conciliacao", icone: ListChecks, cor: "text-sky-600" },
		],
	},
];

/** Nome da tela para o topo, pelo endereço. */
export function tituloDaTela(pathname: string) {
	if (pathname === "/") return "Resumo";
	for (const g of GRUPOS) for (const i of g.itens) if (i.url !== "/" && pathname.startsWith(i.url)) return i.titulo;
	return null;
}

type FiltroMesAnoData = {
	mesAno: MesAno;
	opcoesMesAno: MesAno[];
};

function obterFiltroMesAno(matches: ReturnType<typeof useMatches>) {
	const matchComFiltro = matches.find((match) => {
		const data = match.data as Partial<FiltroMesAnoData> | undefined;
		return Boolean(data?.mesAno && data?.opcoesMesAno);
	});

	if (!matchComFiltro) return null;

	const data = matchComFiltro.data as FiltroMesAnoData;
	return {
		pathname: matchComFiltro.pathname,
		mesAno: data.mesAno,
		opcoesMesAno: data.opcoesMesAno,
	};
}

/** Os grupos que a pessoa fechou, guardados no navegador para o menu lembrar. */
const CHAVE_GRUPOS_FECHADOS = "menu-grupos-fechados";

function gruposFechados(): string[] {
	try {
		const lido = JSON.parse(localStorage.getItem(CHAVE_GRUPOS_FECHADOS) ?? "[]");
		return Array.isArray(lido) ? lido.filter((t): t is string => typeof t === "string") : [];
	} catch {
		return [];
	}
}

function guardarGruposFechados(titulos: string[]) {
	try {
		localStorage.setItem(CHAVE_GRUPOS_FECHADOS, JSON.stringify(titulos));
	} catch {
		// Navegador sem armazenamento (modo privado): o menu só não lembra.
	}
}

function itemAtivo(pathname: string, url: string) {
	return url === "/" ? pathname === "/" : pathname.startsWith(url);
}

/**
 * Grupo do menu que abre e fecha pelo título, como no financeiro da Quattor, e
 * lembra os grupos fechados entre uma visita e outra (no navegador). O grupo da
 * tela atual fica sempre aberto; com o menu recolhido em ícones, todos
 * aparecem (sem título não haveria onde clicar para abrir).
 */
function Grupo({ grupo, pathname }: { grupo: (typeof GRUPOS)[number]; pathname: string }) {
	const { state, isMobile } = useSidebar();
	const temAtivo = grupo.itens.some((i) => itemAtivo(pathname, i.url));
	const [aberto, setAberto] = useState(true);
	// O servidor desenha tudo aberto; no navegador, fecha o que a pessoa fechou da última vez.
	useEffect(() => {
		if (gruposFechados().includes(grupo.titulo)) setAberto(false);
	}, [grupo.titulo]);
	const soIcones = state === "collapsed" && !isMobile;
	function alternar(abrir: boolean) {
		setAberto(abrir);
		const fechados = gruposFechados().filter((t) => t !== grupo.titulo);
		guardarGruposFechados(abrir ? fechados : [...fechados, grupo.titulo]);
	}
	return (
		<Collapsible open={soIcones || aberto || temAtivo} onOpenChange={alternar} className='group/grupo'>
			<SidebarGroup className='py-1'>
				<SidebarGroupLabel asChild>
					<CollapsibleTrigger className='w-full text-[11px] tracking-wider uppercase hover:text-sidebar-foreground'>
						{grupo.titulo}
						<ChevronRight className='ml-auto size-3.5 transition-transform group-data-[state=open]/grupo:rotate-90' />
					</CollapsibleTrigger>
				</SidebarGroupLabel>
				<CollapsibleContent>
					<SidebarGroupContent>
						<SidebarMenu>
							{grupo.itens.map((item) => (
								<SidebarMenuItem key={item.url}>
									<SidebarMenuButton asChild tooltip={item.titulo} isActive={itemAtivo(pathname, item.url)}>
										<Link to={item.url}>
											<item.icone className={item.cor} />
											<span>{item.titulo}</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							))}
						</SidebarMenu>
					</SidebarGroupContent>
				</CollapsibleContent>
			</SidebarGroup>
		</Collapsible>
	);
}

export function AppSidebar({ usuario }: { usuario: { nome: string; email: string } }) {
	const matches = useMatches();
	const { pathname } = useLocation();
	const mesAnoContext = useMesAnoContext();
	const filtroMesAno = obterFiltroMesAno(matches);
	const [mesAnoValue, setMesAnoValue] = useState("");

	useEffect(() => {
		if (!filtroMesAno) return;
		const opcoes = filtroMesAno.opcoesMesAno.map((opcao) =>
			formatarMesAno(opcao.mes, opcao.ano),
		);
		const atual = mesAnoContext
			? formatarMesAno(mesAnoContext.mesAno.mes, mesAnoContext.mesAno.ano)
			: "";
		const valorInicial = opcoes.includes(atual) ? atual : (opcoes[0] ?? "");
		if (!valorInicial) return;
		setMesAnoValue(valorInicial);
		if (mesAnoContext) {
			const parsed = parseMesAnoValue(valorInicial);
			if (
				parsed &&
				(parsed.mes !== mesAnoContext.mesAno.mes ||
					parsed.ano !== mesAnoContext.mesAno.ano)
			) {
				mesAnoContext.setMesAno(parsed);
			}
		}
	}, [filtroMesAno, mesAnoContext]);

	function handleMesAnoChange(value: string) {
		setMesAnoValue(value);
		if (!mesAnoContext) return;
		const parsed = parseMesAnoValue(value);
		if (parsed) {
			mesAnoContext.setMesAno(parsed);
		}
	}

	return (
		<Sidebar collapsible='icon'>
			<SidebarHeader>
				<SidebarMenu>
					<SidebarMenuItem>
						<SidebarMenuButton asChild size='lg'>
							<Link to='/' className='flex items-center gap-2'>
								{/* Logo - visível quando sidebar aberta */}
								<div className='flex min-w-0 flex-1 items-center overflow-hidden  group-data-[collapsible=icon]:hidden'>
									<img
										src='/logo.png'
										alt='Brassaco'
										className='h-8 w-auto object-left'
									/>
								</div>
								{/* Ícone - visível quando sidebar fechada */}
								<div className='hidden size-8 shrink-0 items-center justify-center overflow-hidden  group-data-[collapsible=icon]:flex'>
									<img
										src='/icon.png'
										alt='Brassaco'
										className='size-8 object-contain'
									/>
								</div>
							</Link>
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarHeader>
			<SidebarContent>
				{GRUPOS.map((grupo) => (
					<Grupo key={grupo.titulo} grupo={grupo} pathname={pathname} />
				))}
				{filtroMesAno ? (
					<SidebarGroup>
						<SidebarGroupLabel className='text-[11px] tracking-wider uppercase'>Filtro</SidebarGroupLabel>
						<SidebarGroupContent>
							<div className='px-2 text-sm'>
								<label htmlFor='mesAnoSidebar' className='text-xs font-medium'>
									Mês/Ano
								</label>
								<Select value={mesAnoValue} onValueChange={handleMesAnoChange}>
									<SelectTrigger
										id='mesAnoSidebar'
										className='mt-1 w-full text-sm'>
										<SelectValue placeholder='Selecione o mês' />
									</SelectTrigger>
									<SelectContent>
										{filtroMesAno.opcoesMesAno.map((opcao) => {
											const valor = formatarMesAno(opcao.mes, opcao.ano);
											return (
												<SelectItem
													key={`${opcao.mes}-${opcao.ano}`}
													value={valor}>
													{valor}
												</SelectItem>
											);
										})}
									</SelectContent>
								</Select>
							</div>
						</SidebarGroupContent>
					</SidebarGroup>
				) : null}
			</SidebarContent>
			<SidebarFooter>
				<SidebarMenu>
					<SidebarMenuItem>
						<Form method='post' action='/sair'>
							<SidebarMenuButton type='submit' tooltip={`Sair (${usuario.nome})`} className='h-auto py-2'>
								<LogOut className='text-muted-foreground' />
								<span className='flex min-w-0 flex-col items-start leading-tight'>
									<span className='truncate text-sm font-medium'>{usuario.nome}</span>
									<span className='text-xs text-muted-foreground'>Sair</span>
								</span>
							</SidebarMenuButton>
						</Form>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarFooter>
			<SidebarRail />
		</Sidebar>
	);
}
