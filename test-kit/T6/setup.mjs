import { addProject } from "../kit.mjs";
const F="/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/T6/";
for (const n of ["ui","um","edge"]) console.log(addProject(F+n,"T6-"+n).slice(0,200));
