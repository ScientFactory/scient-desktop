import { readVisualCache, saveVisualCache } from "./visualCacheStorage";
import {
  compilerProfile,
  encodeCompiledDocument,
  maxSnapshotBytes,
  restoreCompiledDocument,
} from "./scientTeXCompiler";
import { scientTeXDigest } from "./scientTeX";
import type { LatexVisualDocument } from "./latexVisualDocument";

// Disposable, profile-local compiler output. A missing database or CryptoKey
// simply means recompile. No project path or editing lease comes from storage.
const database = "scient-visual-compiled";

function identity(scope: string) {
  return scientTeXDigest(JSON.stringify([compilerProfile, scope])).then((id) => id + ".scienttex");
}

export async function saveCompiledDocument(scope: string, doc: LatexVisualDocument, setup: string) {
  try {
    const bytes = encodeCompiledDocument(doc, setup);
    if (!bytes) return false;
    await saveVisualCache(database, await identity(scope), bytes);
    return true;
  } catch {
    return false;
  }
}

async function read(scope: string, source: string, setup: string, deadline: number) {
  const bytes = await readVisualCache(database, await identity(scope), maxSnapshotBytes, deadline);
  return bytes ? restoreCompiledDocument(bytes, source, setup) : null;
}

export async function loadCompiledDocument(scope: string, source: string, setup: string) {
  // A cold or blocked storage backend must not consume the opening deadline.
  const budget = 150;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(scope, source, setup, performance.now() + budget),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), budget);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
