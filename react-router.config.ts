import type { Config } from "@react-router/dev/config";

export default {
  // Config options...
  // Server-side render by default, to enable SPA mode set this to `false`
  ssr: true,
  // Middleware: o login (app/models/sessao.server.ts) barra loader e action de todas as telas.
  future: { v8_middleware: true },
} satisfies Config;
