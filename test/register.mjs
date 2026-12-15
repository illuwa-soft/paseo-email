import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const base = dirname(fileURLToPath(context.parentURL));
      const candidate = resolve(base, specifier);
      if (!existsSync(candidate) && existsSync(`${candidate}.ts`)) {
        return {
          shortCircuit: true,
          url: pathToFileURL(`${candidate}.ts`).href,
        };
      }
    }
    return nextResolve(specifier, context);
  },
});
