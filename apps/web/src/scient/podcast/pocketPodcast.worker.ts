import { env } from "onnxruntime-web/wasm";
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import ortModuleUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import "pocket-tts-onnx/worker";

env.wasm.wasmPaths = { wasm: ortWasmUrl, mjs: ortModuleUrl };
// Scient already manages the model files and removes them from Settings.
Object.defineProperty(globalThis, "caches", { value: undefined });
