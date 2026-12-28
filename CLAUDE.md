# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev          # Dev server at http://localhost:5173 (HMR)
npm run build        # Production build (output: build/client + build/server)
npm run start        # Serve production build on port 3000
npm run typecheck    # react-router typegen && tsc (run after adding routes)
```

After adding or modifying routes in `app/routes.ts`, run `npm run typecheck` to regenerate `+types/` in `.react-router/`.

Docker builds in 4 stages (`node:20-alpine`). The final image runs `npm run start` on port 3000. Prisma `generate` runs inside the Docker build; you do not need to do it locally unless you change `schema.prisma`.

## Architecture

**Stack:** React Router v7 (SSR) · Prisma 6 · MongoDB · TailwindCSS v4 · shadcn/ui · Recharts · PocketBase (file uploads)

### Layer structure

| Layer | Location | Rule |
|---|---|---|
| Database client | `app/db.server.ts` | Singleton `PrismaClient`. Import as `import { db } from "~/db.server"`. Never instantiate directly. |
| Data access | `app/models/*.server.ts` | All Prisma queries live here. Server-only (`.server.ts` = excluded from client bundle). |
| Routes | `app/routes/*.tsx` | Export `loader` (GET), `action` (mutations), and a default React component. Route tree is in `app/routes.ts`. |
| Shared utilities | `app/lib/` | Date helpers (`mes-ano.ts`), formatters. |
| Business logic | `app/utils/financeiro.ts` | `calcularSaudeFinanceira` — the single source of truth for financial KPIs. |
| Context | `app/context/mes-ano-context.tsx` | `MesAnoContext` propagates the selected month/year across the layout without prop drilling. |
| Components | `app/components/` | UI components; `app/components/ui/` holds shadcn primitives. |

The root layout (`app/routes/_layout.tsx`) wraps every page in `<MesAnoProvider>` and `<SidebarProvider>`.

### Database schema (MongoDB via Prisma)

| Model | Purpose |
|---|---|
| `despesas` | Expenses: `tipo` = `"fixo"` or `"variavel"`, `conta` = category, `pago` flag |
| `receitas` | Revenues |
| `compras` | Purchases (NF/invoices): `nf` is a JSON blob |
| `estoque` | Monthly stock snapshots (used for CMV) |
| `fornecedores` | Suppliers — owned by the ERP, so `nome` is `@map("razaoSocial")`. The ERP requires a unique `codigo` plus `cidade`, `bairro`, `ativo`, `criadoEm`, `atualizadoEm`: always create through `createFornecedor`, which fills them (next code = max + 1, 6 digits). Never delete — the ERP deactivates (`ativo: false`). |
| `produtos_preco` | Product price catalogue — fed by the ERP: `codigo` is an `Int` and `unidade` is `@map("unid")` |

The database now lives on the self-hosted instance (`easypanel.quattoracademia.com`), shared with the Quattor ERP, which owns `fornecedores` and `produtos_preco` and writes them in its own shape — hence the `@map`s above. The ERP also owns ~25 other collections in the same database (`vendas`, `notas_fiscais_*`, `produtos`, `ncms`, …) that this app must not touch.

### Contas corrente — removed

The bank-account feature (auto-posting extrato entries, `saldo` tracking, the home balance cards and the `contaCorrente` field on despesas/receitas) was **removed from the code**. The MongoDB collections `contas_corrente` and `conta_corrente_saldo_mensal` and the `contaCorrente` field on existing documents were deliberately left untouched in the database, but nothing reads or writes them. Do not reintroduce them without being asked.

### Date handling — critical

All dates are stored as **UTC midnight** (from `<input type="date">` → e.g. `2026-04-01T00:00:00.000Z`). Always use `getUTC*` accessors, never local-time ones. Use the helpers in `~/lib/mes-ano.ts`:

- `obterMesAnoDaDataCivilUTC(data)` — extract month/year from a UTC-midnight date
- `isMesmoMesAnoDataCivilUTC(data, mes, ano)` — compare month/year
- `obterMesAnoAtual()` — current month/year in `America/Sao_Paulo`

### Financial KPIs (home dashboard)

All logic is in `app/utils/financeiro.ts → calcularSaudeFinanceira`. Mercadoria is counted **once** per metric, never twice: despesas with conta Revenda are the paid merchandise, and are excluded from the "variáveis" sum. Compare contas and tipos with the helpers in `financeiro.ts` (`ehRevenda`, `ehDespesaFixa`, …), which ignore case, accents and spaces: entries written outside the app arrived as "revenda". See `docs/metricas-home.md` for full explanation of every metric.

- **Lucro líquido** (cash view) = Receitas − Revenda paga − Variáveis (excl. Revenda) − Fixas
- **Lucro real** = Receitas − CMV − Variáveis (excl. Revenda) − Fixas, with **CMV = estoque inicial + Compras NF − estoque final**. CMV must use Compras NF (stock is valued at invoice cost), never Revenda.
- **Estoque**: the `estoque` record dated day 1 of a month (`local: "todas"`) is that month's **opening** stock; the closing stock is the next month's day-1 record. While it doesn't exist, lucro real is `null` ("aguardando").
- **Ponto de equilíbrio** = Fixas / margem %, using the **CMV** margin; falls back to the cash margin only when CMV is unavailable (`baseEquilibrio`). `status` follows the same rule (lucro real, else lucro líquido).

### Fluxo de caixa and Stone

`/fluxo_caixa` (`app/models/fluxo-caixa.server.ts`) is a **read-only forecast** from today on: Stone card receivables, card sales the Stone hasn't reported yet (estimated from the PDV `vendas`), Inter `cobrancas` / `boletos_externos` a receber, unpaid `despesas` and unpaid `folha` entries. It never writes `receitas`. ERP collections are read with `db.$runCommandRaw` aggregates — always pass `cursor: { batchSize }`, or Mongo returns only the first 101 documents.

Stone (`app/models/stone.server.ts`, config in `app/lib/stone.ts`): the Conciliation API publishes one file per machine (StoneCode) per day, from 05:00 of the next day. Files are downloaded in order, without gaps, into our own collections `stone_parcelas` (one per installment) and `stone_arquivos` (one per machine-day); each page load auto-downloads up to 12 pending files (a larger backlog catches up over several loads, or all at once with the button). Keys are env vars `STONE_KEY_QI`, `STONE_KEY_QNE`, `STONE_KEY_NRT`, `STONE_KEY_SDS` (Sacobras), one per **CNPJ**: each opens only its own CNPJ's StoneCodes. The QI and NRT machines are registered under each other's CNPJ (on purpose), so each machine maps a key to the store where it physically is. A store with no key on the server has its cards estimated from the PDV. Do not run `prisma db push` against the shared database.

Saldos (`saldos` collection, `app/models/saldos.server.ts`) are typed by the user per account (banks and cash on hand) and are the starting point of the fluxo's acumulado (only in the all-stores view). They are not the removed contas corrente feature: nothing posts to them automatically.

### Caixa (PDV cash)

`/caixa` (`app/models/caixa.server.ts`) lists the PDV's `fechamentos_caixa` and the sangrias in `movimentos_caixa` (both ERP-owned, read only). Nothing is posted without the user confirming: confirming a day creates a `receitas` `dinheiro` entry with `vendasDinheiro`, marked `origem_caixa = "LOJA|YYYY-MM-DD"`; confirming a sangria creates a paid `despesas` entry marked `origem_sangria = <movimento _id>`; ignored sangrias go to `sangrias_ignoradas`. The markers make re-confirming idempotent. Values are always re-read from the PDV on the server, never taken from the form. Exception: when a store closed the caixa wrong, the user can type the dinheiro value (`ajustarReceitaCaixa`); the receita is then marked `caixa_ajustado: true`, and only an explicit "Voltar ao PDV" resets it to `vendasDinheiro`. Cash is not deposited in a bank.

### Conciliação

`/conciliacao` (`app/models/conciliacao.server.ts`) turns each Stone deposit day (`stone_arquivos.depositos`) into a `receitas` `cartao` entry, only when the user confirms, marked `origem_stone = "STONECODE|YYYY-MM-DD"` (idempotent; the value is re-read from the stored file). Card receitas are booked to the **store where the machine is** (`MAQUINAS_STONE.loja`), from 2026-12-01 on. When a day's deposit differs from what was expected, the reason is usually a Stone charge (`financialEventAccounts`, e.g. "Charge" R$ 79/month on the QI and QNE machines — likely machine rental), stored in `stone_arquivos.eventos` (files downloaded before that are re-fetched once, only for days with a difference). The user can post it as a paid despesa (Servicos, fixo, fornecedor Stone), marked `origem_stone_evento = "STONECODE|eventId"` (idempotent; value re-read from the stored file). Before that the user typed cards by bank account (CNPJ), so a day with hand-typed `cartao` receitas is shown as "já digitada" and compared by the day total.

The page also checks cards against what was expected (`getConferenciaCartao`, read only): installments in `stone_parcelas` due on or before the machine's last downloaded file and still unpaid (a deposit that didn't arrive), each deposit day against the sum of installments due that day (`previsto`), and, per store and day, PDV card sales (`vendas`, debit + credit, `misto` split) against what that store's machine captured (gross, cancelled excluded). Differences under R$ 0,05 are rounding. A day's PDV-vs-machine difference can be marked as explained with a reason (`cartao_diferencas_explicadas`: loja, dia, diferenca, motivo, usuario); it leaves the warnings only while the difference is the same value (recomputed on the server), and can be undone. ERP read helpers (`consultar`, `lerData`, `dataMongo`) live in `app/models/erp.server.ts`.

Pix/boletos come from the **Inter statement** (`app/models/inter.server.ts`, scope `extrato.read` only, the same three integrations the PDV uses: env vars `INTER_BASE_URL` and `INTER_{MATRIZ,NRT,SDS}_{CLIENT_ID,CLIENT_SECRET,CERT,KEY}`, PEM in base64). The receita `pix` of a day is all credits of that account (pix + boleto), minus the ones the user unchecks as not-sales (`inter_excluidos`); credits paid by a group CNPJ (`contas_inter`) come unchecked. Matriz is booked as QI. Marker `origem_inter = "CONTA|YYYY-MM-DD"`; the value is recomputed from the statement on the server. Only days before today (today's statement is incomplete). PDV pix alone is not enough: it covers only part of what lands in the Inter accounts. The other direction is checked (`getConferenciaPix`, read only): every PDV pix must be in the statement of its store's account (`CONTA_INTER_DA_LOJA`: QI and QNE share MATRIZ). QR pix match by `txid` (exact); `antecipado` pix match in passes: first by the client's CPF/CNPJ (`clienteCpfCnpj` = the payer's in the statement), from 7 days before the sale to 30 days after (`DIAS_DEPOIS_PIX_PELO_DOCUMENTO`: clients who pay later), same value, or one pix paying several sales (945 = 715 + 230), or in parts; then same value from 7 days before the sale to 1 day after; then up to R$ 1,00 off (typo); then several payers typed in `pixPagador` (`partesDoPagador`: "500,00 (FULANO) 24,40 (BELTRANO)" or "500,00 de Fulano e 24,40 de Beltrano"), each part a credit and all adding up to the sale; then by payer name (`pixPagador` vs the statement), as split payments near the sale (also when a relative with the same surname paid the rest within 60 minutes) or a payment up to 30 days before (`DIAS_ANTES_PIX_PELO_NOME`). Matches by these looser rules count as found (the screen lists only what is missing). PDV `cobrancas` are checked too: a paid boleto matches by `nossoNumero` (statement `detalhes.nossoNumero`), a paid cobrança pix or bolepix by `txid`; a boleto the PDV saved without `nossoNumero` (the Inter returned the line before the number) matches a paid boleto of the same value in the client's name, from 30 days before to 5 days after its due/received day, whose number belongs to no other cobrança; every RECEBIDO due or received in the period must be in the statement; each ATRASADO (and EXPIRADO in the period) is searched for a payment (its own, meaning the PDV status is stale; else a same-value credit after it was issued, by client name; then up to 4 direct pix by the client that add up to it, e.g. 361,40 + 100,00; or, weaker, by value only). The client name match also compares names without spaces ("D G Odontologia" = "DG Odontologia"). The statement is read once per page load (`lerExtratosInter`, starting 30 days before the period) and shared by the list and the check.

### Login (PDV gerentes only)

Every screen requires login with the **PDV's e-mail and password, gerentes only** (`app/models/sessao.server.ts`). The password is checked by the PDV (`POST {PDV_URL}/api/financeiro/entrar`, same 5-error lockout); here there is only a signed cookie (`__financeiro`, 7 days), whose secret is `SESSION_SECRET` or, without it, derived from `PDV_API_KEY`. Every 30 min the session asks the PDV (`GET …/entrar?usuarioId=`) whether the person is still an active gerente. The guard is a **middleware** on `_layout.tsx` (`future.v8_middleware`), so it covers loaders and actions of every screen; get the user with `context.get(usuarioContexto)`. Actions sent to the PDV carry `usuario` (recorded there as "Financeiro · <nome>"). `/entrar`, `/sair` and `/mcp` are outside the layout.

### MCP connector (read only)

`/mcp/<FINANCEIRO_MCP_CHAVE>` (`app/routes/mcp.ts`, `app/models/mcp.server.ts`) is a hand-rolled MCP server (streamable HTTP, stateless, JSON responses) so Claude (Duet / claude.ai custom connector) can follow the accounts. It is outside the layout (no PDV login); the key goes in the path (or `Authorization: Bearer`), and without the env var the connector is off. Tools, all read only: `pendencias_conciliacao`, `contas_a_pagar`, `inadimplentes`, `fluxo_de_caixa`; they reuse the same model functions as the screens. Never add a tool that writes (lançar, baixa, pagar): those stay on the screens, confirmed by the user.

### Contas a receber, Inadimplentes and Vendas (via PDV)

`/vendas` is the PDV's /admin/vendas through `{PDV_URL}/api/financeiro/vendas` (read only, plus marking a Pix antecipado as found in the statement and the baixa of an open parcela). The boleto PDF, the cupom and the Pix-na-entrega QR come from the same API (`?documento=boleto|cupom|pix`) through `/vendas/:vendaId/documento?tipo=…`, so they open without a PDV login. Each venda comes with `rotuloPagamento`, `condicaoRotulo`, `valorPixAntecipado` and `geraCobranca` computed by the PDV.

`/inadimplentes` works the same way through `{PDV_URL}/api/financeiro/inadimplentes` (devedores, expirados, resumo, últimos pagamentos, baixa and "Atualizar do Inter", all done by the PDV). The print sheets come from the same APIs (`?documento=impressao`) through `/inadimplentes/impressao` and `/contas_a_receber/impressao` (the latter with the screen's filter). The baixa form is `app/components/baixa-pdv.tsx`.

`/contas_a_receber` shows the PDV's carteira (`cobrancas` + `boletos_externos`) through the PDV's own API, `GET/POST {PDV_URL}/api/financeiro/recebiveis` with `Authorization: Bearer {PDV_API_KEY}` (the PDV checks it against its `FINANCEIRO_API_KEY`). The query and the baixa are the PDV's (`consultarRecebiveis`, `baixarNaLoja`, `confirmarPixNaChave`): the PDV cancels the boleto / takes the QR off the air at Inter and records `baixadoPor = "Financeiro"`. This app never writes to `cobrancas` nor calls Inter for it (`app/models/pdv.server.ts`).

### File uploads

PocketBase handles file storage for expense receipts (`comprovante`) and boletos. Upload logic is in `app/models/pocketbase.server.ts`. The URL is stored as a string on the `despesas` record.

### Business domain vocabulary

All code uses Portuguese names: `despesas` (expenses), `receitas` (revenues), `compras` (purchases), `fornecedores` (suppliers), `contas corrente` (bank accounts), `extrato` (bank statement entry), `loja` (store branch: QI/QNE/NRT/SDS), `pago` (paid flag).
