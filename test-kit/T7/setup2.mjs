import { addProject } from "../kit.mjs"; const R="/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/T7/";
for (const n of process.argv.slice(2)) console.log(addProject(R+n,"T7-"+n).slice(-200));
