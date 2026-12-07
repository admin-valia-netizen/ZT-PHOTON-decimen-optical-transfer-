import type { Plugin } from "vite";
import { renameSync, rmdirSync } from "node:fs";
import { resolve } from "node:path";

/** Vite names HTML output after its input path, so send/index.html lands at
 *  send/index.html. Standalone builds want one file with a memorable name. */
export function emitAs(outDir: string, from: string, to: string): Plugin {
  return {
    name: "emit-standalone-as",
    enforce: "post",
    writeBundle() {
      renameSync(resolve(outDir, from), resolve(outDir, to));
      rmdirSync(resolve(outDir, from.split("/")[0]!));
    },
  };
}
