import { addProject } from "../kit.mjs";
const R="/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/T1/";
for (const n of ["main","multi"]) console.log(addProject(R+n,"T1-"+n).slice(-300));
