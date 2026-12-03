/**
 * Máquinas Stone e onde cada uma fica.
 *
 * A Stone organiza tudo por StoneCode, e cada StoneCode pertence a um CNPJ:
 * só a chave da API daquele CNPJ abre o arquivo dele. As máquinas da QI e da
 * NRT estão cadastradas trocadas (a da QI no CNPJ da Plastibra/NRT e a da NRT
 * no da Brassaço matriz/QI), e vão continuar assim — por isso cada máquina
 * diz qual chave usa (`chaveEnv`) e, separado, em qual loja as vendas entram.
 *
 * As chaves ficam no ambiente (`.env` e stack do Portainer), nunca no código.
 * Loja sem máquina aqui (ou sem chave no servidor) tem os cartões estimados pelo PDV.
 */
export type MaquinaStone = {
	stoneCode: string;
	/** Loja onde a máquina fica e onde as vendas entram. */
	loja: string;
	/** Variável de ambiente com a chave da API do CNPJ dono do StoneCode. */
	chaveEnv: string;
	/** Empresa dona do StoneCode (e da conta onde a Stone deposita). */
	titular: string;
	apelido: string;
};

export const MAQUINAS_STONE: MaquinaStone[] = [
	{ stoneCode: "136583098", loja: "QI", chaveEnv: "STONE_KEY_NRT", titular: "Plastibra", apelido: "QI (CNPJ Plastibra)" },
	{ stoneCode: "218459576", loja: "QNE", chaveEnv: "STONE_KEY_QNE", titular: "Brassaço filial", apelido: "FILIAL" },
	{ stoneCode: "745133364", loja: "NRT", chaveEnv: "STONE_KEY_QI", titular: "Brassaço", apelido: "BEL (CNPJ Brassaço matriz)" },
	{ stoneCode: "346879526", loja: "SDS", chaveEnv: "STONE_KEY_SDS", titular: "Sacobras", apelido: "SDS (CNPJ Sacobras)" },
];

/** `accountType` do arquivo da Stone → tipo de cartão (conferido com os prazos: 1 cai em D+1, 2 em D+30). */
export function tipoCartaoStone(accountType: string | number | null | undefined) {
	switch (String(accountType ?? "")) {
		case "1":
			return "debito";
		case "2":
			return "credito";
		case "3":
			return "pre-pago";
		default:
			return null;
	}
}

/**
 * Prazo e taxa usados para ESTIMAR o recebimento das vendas de cartão que a
 * Stone ainda não informou (as de hoje e as de loja sem chave). Taxas observadas
 * nos arquivos da Stone em dez/2026; o valor real substitui a estimativa
 * assim que o arquivo do dia é baixado.
 */
export const ESTIMATIVA_CARTAO = {
	debito: { dias: 1, taxa: 0.0181 },
	credito: { dias: 30, taxa: 0.0282 },
} as const;
