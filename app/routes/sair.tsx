import { redirect } from "react-router";
import type { Route } from "./+types/sair";
import { encerrarSessao } from "~/models/sessao.server";

export async function action({ request }: Route.ActionArgs) {
	return encerrarSessao(request);
}

export function loader() {
	return redirect("/");
}
