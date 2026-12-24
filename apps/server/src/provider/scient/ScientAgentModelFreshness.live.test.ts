// oxlint-disable effecttsgo/node-builtin-import -- Isolated native Agent qualification fixture.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { checkOmpProviderStatus, ForceNativeModelRefresh } from "../OmpProvider.ts";
import { makeOmpRpcProcess } from "../omp/OmpRpcProcess.ts";
import * as OmpExecutableGate from "../omp/OmpExecutableGate.ts";
import { scientAgentTarget } from "./ScientAgentTarget.ts";

const binary = process.env.SCIENT_AGENT_QUALIFY_BINARY;
const executablePath = process.env.PATH ?? "";
// Match Agent's startup discovery sources at qualification time, keeping this fixture local.
const disabledProviders =
  "abliteration,aiand,aimlapi,alibaba-coding-plan,alibaba-token-plan,amazon-bedrock,anthropic,arkanecloud,baseten,bedrock-mantle,bifrost,cerebras,charm-hyper,chutes,cline-pass,cloudflare-ai-gateway,cloudflare-workers-ai,commandcode,coralbricks,coralbricks-subscription,coreweave,cursor,deepinfra,deepseek,devin,firepass,fireworks,github-copilot,gitlab-duo-agent,gmi-cloud,google,google-vertex,groq,helmcode,huggingface,inception,kilo,kimi-code,kimi-code-global,liquid,litellm,lm-studio,local,meta,mistral,modal,moonshot,muse-code,nace,nanogpt,novita,nvidia,ollama,ollama-cloud,openai,opencode-go,opencode-zen,openrouter,otari,qianfan,qwen-portal,refuseless,sakana,sambanova,scaleway,siliconflow,siliconflow-cn,singularityapi-dev,singularityapi-tech,stencil,stepfun,subq,synthetic,together,typesafe,umans,venice,vercel-ai-gateway,verda,vllm,wafer-serverless,web,xai,xai-oauth,xiaomi,xiaomi-token-plan-ams,xiaomi-token-plan-cn,xiaomi-token-plan-sgp,yolo-auto,zai,zenmux,zhipu-coding-plan,kiro,openai-codex,minimax-code,minimax-code-cn,azure,minimax,minimax-cn,modular,llama.cpp".split(
    ",",
  );

describe.skipIf(!binary)("Desktop and Agent model discovery", () => {
  it.effect(
    "Desktop discovers a warm-cache model through the compiled Agent and retains it on failure",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desktop-agent-freshness-")),
        );
        let ids = ["first"];
        let failed = false;
        let requests = 0;
        const server = NodeHttp.createServer((_request, response) => {
          requests++;
          response.writeHead(failed ? 503 : 200, { "content-type": "application/json" });
          response.end(
            JSON.stringify(
              failed ? { error: "synthetic failure" } : { data: ids.map((id) => ({ id })) },
            ),
          );
        });
        yield* Effect.promise(
          () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
        );
        try {
          const address = server.address();
          if (!address || typeof address === "string") throw new Error("Missing fixture address");
          yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(root, "agent")));
          yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(root, "home")));
          yield* Effect.promise(() =>
            NodeFSP.writeFile(
              NodePath.join(root, "agent/config.yml"),
              JSON.stringify({ disabledProviders }),
            ),
          );
          yield* Effect.promise(() =>
            NodeFSP.writeFile(
              NodePath.join(root, "agent/models.yml"),
              JSON.stringify({
                providers: {
                  "paired-freshness": {
                    baseUrl: `http://127.0.0.1:${address.port}/v1`,
                    api: "openai-completions",
                    apiKey: "synthetic",
                    discovery: { type: "openai-models-list" },
                  },
                },
              }),
            ),
          );
          const environment = {
            PATH: executablePath,
            HOME: NodePath.join(root, "home"),
            SCIENT_AGENT_ROOT: root,
            TERM: "dumb",
          };
          const probe = (force: boolean) =>
            Effect.gen(function* () {
              const gate = yield* OmpExecutableGate.OmpExecutableGate;
              return yield* checkOmpProviderStatus(
                scientAgentTarget,
                { enabled: true, binaryPath: binary ?? "" },
                environment,
                (options) =>
                  makeOmpRpcProcess(options).pipe(
                    Effect.provideService(OmpExecutableGate.OmpExecutableGate, gate),
                  ),
                root,
              ).pipe(Effect.provideService(ForceNativeModelRefresh, force));
            }).pipe(Effect.provide(Layer.merge(NodeServices.layer, OmpExecutableGate.layer)));
          const first = yield* probe(true);
          expect(first.models.some((model) => model.slug === "paired-freshness/first")).toBe(true);
          expect(first.modelFreshness?.error).toBeNull();
          const count = requests;
          ids = ["first", "new-model"];
          const warm = yield* probe(false);
          expect(warm.models.some((model) => model.slug.endsWith("/new-model"))).toBe(false);
          expect(requests).toBe(count);
          const refreshed = yield* probe(true);
          expect(refreshed.models.some((model) => model.slug.endsWith("/new-model"))).toBe(true);
          expect(refreshed.modelFreshness?.lastSuccessAt).not.toBeNull();
          failed = true;
          const failure = yield* probe(true);
          expect(failure.models.some((model) => model.slug.endsWith("/new-model"))).toBe(true);
          expect(failure.modelFreshness?.error).not.toBeNull();
          expect(failure.modelFreshness?.lastSuccessAt).toBe(
            refreshed.modelFreshness?.lastSuccessAt,
          );
        } finally {
          server.closeAllConnections();
          yield* Effect.promise(
            () => new Promise<void>((resolve) => server.close(() => resolve())),
          );
          yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
        }
      }),
    90_000,
  );
});
