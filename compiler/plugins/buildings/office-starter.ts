import type { Plugin } from "vite";
import { buildFramedOffice } from "./framed-office.ts";
import lobby from "../../crates/engine/src/studiospec/assets/architecture/office-lobby.prefab.json" with { type: "json" };

/** Produce the same ready-to-play resource on a development server and a static host. */
export function officeStarter(): Plugin {
  const fileName = "starters/framed-office.prefab.json";
  const source = JSON.stringify(buildFramedOffice({
    parameters: { shell: "ground-access" }, context: { interior: lobby }, seed: 0, signal: new AbortController().signal,
  }));
  return {
    name: "studiospec-office-starter",
    configureServer(server) {
      server.middlewares.use(`/${fileName}`, (_request, response) => {
        response.setHeader("Content-Type", "application/json");
        response.end(source);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName, source });
    },
  };
}
