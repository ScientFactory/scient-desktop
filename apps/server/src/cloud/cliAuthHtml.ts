import { rawAsset } from "../rawAsset.ts";

export type LoopbackAuthorizationStage = "dev" | "beta" | "nightly" | "latest";

declare const __T3CODE_BUILD_CHANNEL__: "beta" | "nightly" | "latest" | undefined;

function resolveLoopbackAuthorizationStage(): LoopbackAuthorizationStage {
  return typeof __T3CODE_BUILD_CHANNEL__ === "undefined" ? "dev" : __T3CODE_BUILD_CHANNEL__;
}

const template = rawAsset("cloud/cliAuth.raw.html");

const stageBrands = {
  dev: "Scient (Dev)",
  nightly: "Scient (Nightly)",
  beta: "Scient (Beta)",
  latest: "Scient",
} as const satisfies Record<LoopbackAuthorizationStage, string>;

export function renderLoopbackAuthorizationCompleteHtml(
  stage: LoopbackAuthorizationStage = resolveLoopbackAuthorizationStage(),
): string {
  const stageBrand = stageBrands[stage];

  return template.replaceAll("__stage__", stage).replace("__brand__", stageBrand);
}
