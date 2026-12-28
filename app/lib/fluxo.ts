/**
 * Início do controle de caixa: saldos informados em 01/12/2026 e nada antes
 * disso no fluxo nem na tela Caixa (decisão do usuário em 03/12/2026).
 */
export const INICIO_FLUXO = "2026-12-01";

/**
 * Quantos dias antes da venda o pix antecipado pode ter entrado na conta, na
 * conferência do pix. Fica aqui, e não no model, porque a tela também mostra.
 */
export const DIAS_ANTES_PIX_ANTECIPADO = 7;

/**
 * Pelo nome de quem pagou, a conferência aceita um pix de até tantos dias antes
 * da venda (encomenda paga adiantado). O extrato é lido desde então.
 */
export const DIAS_ANTES_PIX_PELO_NOME = 30;

/**
 * Até quantos dias depois da venda um pix "antecipado" ainda casa com ela, quando
 * quem pagou tem o mesmo CPF/CNPJ do cliente da venda (o cliente que paga depois).
 */
export const DIAS_DEPOIS_PIX_PELO_DOCUMENTO = 30;
