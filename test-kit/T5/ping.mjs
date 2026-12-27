import { pairingUrl } from "../kit.mjs";
try { const u = new URL(pairingUrl()); const r = await fetch(u.origin, { signal: AbortSignal.timeout(5000) }).then((r) => r.status, (e) => "no answer: " + (e.cause?.code ?? e.message)); console.log("origin port", u.port, "->", r); } catch (e) { console.log("pair failed:", String(e.stderr ?? e.message).slice(0, 300)); }
