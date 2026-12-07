import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

export default [
  route("api/alerta-vencimentos", "routes/api.alerta-vencimentos.ts"),
  route("entrar", "routes/entrar.tsx"),
  route("sair", "routes/sair.tsx"),
  layout("routes/_layout.tsx", [
    index("routes/home.tsx"),
    route("despesas", "routes/despesas.tsx"),
   route("despesas/comprovante/:id", "routes/despesas.comprovante.$id.tsx"),
   route("despesas/boleto/:id", "routes/despesas.boleto.$id.tsx"),
   route("contas_a_pagar", "routes/contas_a_pagar.tsx"),
   route("contas_a_receber", "routes/contas_a_receber.tsx"),
   route("contas_a_receber/impressao", "routes/contas_a_receber.impressao.ts"),
   route("inadimplentes", "routes/inadimplentes.tsx"),
   route("inadimplentes/impressao", "routes/inadimplentes.impressao.ts"),
   route("vendas", "routes/vendas.tsx"),
   route("vendas/:vendaId/documento", "routes/vendas.documento.ts"),
   route("fluxo_caixa", "routes/fluxo_caixa.tsx"),
   route("caixa", "routes/caixa.tsx"),
   route("conciliacao", "routes/conciliacao.tsx"),
   route("compras", "routes/compras.tsx"),
   route("folha", "routes/folha.tsx"),
   route("receitas", "routes/receitas.tsx"),
   route("pedidos", "routes/pedidos.tsx"),
  ]),
] satisfies RouteConfig;
