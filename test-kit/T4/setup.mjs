import { addProject } from "../kit.mjs";
const B="/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/T4/";
for (const d of ["main","math0211159","umap"]) console.log(addProject(B+d,"T4-"+d).replace(/token\S*/gi,"").slice(0,200));
