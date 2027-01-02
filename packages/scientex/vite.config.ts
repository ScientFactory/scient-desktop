import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts"],
    platform: "neutral",
    dts: { tsc: { eager: true } },
    deps: { alwaysBundle: [/^@scientfactory\/scient-(?:document|markdown)/] },
  },
});
