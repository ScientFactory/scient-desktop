import {mk} from "./lib.mjs";
const e=`\\documentclass{article}
\\begin{document}
\\subsection{Hone}
Under one.

\\subsection{Htwo}

Under two.

\\subsection{Hthree}\\label{sec:three}

Under three, see \\ref{sec:three}.

Ptext four.
\\end{document}
`;mk("main","lev1.tex",e);
