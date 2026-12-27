import {mk} from "./lib.mjs";
const s=`\\documentclass{article}
\\usepackage{booktabs}
\\begin{document}
\\section{Setone}
\\renewcommand{\\arraystretch}{2.5}
Setone text.

\\section{Settwo}
\\setlength{\\parindent}{3cm}
Settwo text first.

Settwo second paragraph, indented.

\\section{Tabthree}
Tabthree text.

\\begin{tabular}{lr}
Acell & 1 \\\\
Bcell & 2 \\\\
\\end{tabular}

\\section{Cmdfour}
\\newcommand{\\foo}{FOO}
Cmdfour text \\foo.

\\section{Fivelast}
\\small
Fivelast text. % five comment

\\section{Sixend}
Sixend text.
\\end{document}
`;for(const n of ["move1.tex","move2.tex"])mk("main",n,s);mk("pristine","move.tex",s);
