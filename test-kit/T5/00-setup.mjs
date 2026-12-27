import { PAPERS, FX, addProject } from "./lib.mjs";
for (const [t,,d] of Object.values(PAPERS)) console.log(t, addProject(`${FX}/${d}`, t).trim().slice(0,150));
console.log(addProject(`${FX}/synth`, "T5-synth").trim().slice(0,150));
