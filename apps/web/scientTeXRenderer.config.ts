import * as NodeURL from "node:url";
import { defineConfig } from "vite-plus";

// Keep this entry independent of desktop bootstrap, project services and assets.
const src = NodeURL.fileURLToPath(new URL("./src/", import.meta.url));
export default defineConfig({
  publicDir: false,
  resolve: { alias: { "~": src } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/standalone",
    lib: {
      entry: src + "scient/latex/VisualRenderer.tsx",
      formats: ["es"],
      fileName: "scienttex",
      cssFileName: "scienttex",
    },
    rolldownOptions: {
      plugins: [
        {
          name: "standalone-scienttex-boundary",
          generateBundle(_, bundle) {
            for (const chunk of Object.values(bundle)) {
              if (chunk.type !== "chunk") continue;
              for (const id of Object.keys(chunk.modules)) {
                const path = id.replaceAll("\\", "/");
                if (
                  /\/packages\/scientex(?:-integration)?\//u.test(path) ||
                  /\/(?:@tiptap|prosemirror-[^/]+|@scientfactory\/scient-document|src\/scient\/latex\/(?:source|scientTeX))\//u.test(
                    path,
                  ) ||
                  /\/mathlive\/.*\.[cm]?js(?:\?|$)/u.test(path)
                )
                  this.error("Private renderer dependency " + id);
              }
            }
          },
        },
      ],
    },
  },
});
