import { addProject } from "../kit.mjs";
const R="/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/T8/";
for (const n of ["main","edge","multi","vit","umap","big"]) console.log(n, addProject(R+n,"T8-"+n).slice(-160).trim());
