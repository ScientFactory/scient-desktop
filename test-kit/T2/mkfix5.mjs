import {mk} from "./lib.mjs";
const s=(x,y="Setone text.")=>`\\documentclass{article}
\\begin{document}
\\section{Setone}
${x}${y}

\\section{Tabthree}
Tabthree text.

\\begin{tabular}{lr}
Acell & 1 \\\\
Bcell & 2 \\\\
\\end{tabular}

\\section{Sixend}
Sixend text. % end comment
\\end{document}
`;
mk("main","mvA.tex",s("\\renewcommand{\\arraystretch}{2.5}\n"));mk("main","mvB.tex",s("\\setlength{\\parindent}{3cm}\n"));mk("main","mvC.tex",s("\\small\n"));mk("main","mvD.tex",s(""));
