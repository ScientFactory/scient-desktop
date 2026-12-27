import {mk} from "./lib.mjs";
const h=`\\documentclass{article}
\\usepackage{hyperref}
\\begin{document}
\\section{Alphahead}\\label{sec:a}
Alpha body.

\\section{Betahead}
\\label{sec:b}
Beta body.

\\section{Gammahead}\\label{sec:c}

Gamma body.

\\section{Deltahead}\\label{sec:d}

\\subsection{Epshead}
Eps body.
\\end{document}
`;mk("main","label1.tex",h);mk("pristine","label1.tex",h);
// block boundaries
const b=`\\documentclass{article}
\\usepackage{amsmath,graphicx}
\\begin{document}
\\section{Headone}
Afterhead text.

\\begin{itemize}
\\item Itemone text
\\item Itemtwo text
\\end{itemize}
Afterlist text. % comment A

\\begin{figure}[h]
\\centering
\\rule{2cm}{1cm}
\\caption{Figcap.}\\label{fig:x}
\\end{figure}
Afterfig text.

\\begin{table}[h]
\\centering
\\begin{tabular}{lr}
Acell & 1 \\\\
Bcell & 2 \\\\
\\end{tabular}
\\caption{Tabcap.}\\label{tab:x}
\\end{table}
Aftertab text.
\\[ a = b + c \\]
Aftereq text.

\\begin{verbatim}
raw  text %
\\end{verbatim}
Afterverb text.

\\begin{weirdenv}
odd stuff
\\end{weirdenv}

Afterweird text.

Paraone text.
% full comment line
Paratwo joined text.

Lastpara text.
\\end{document}
`;for(const n of ["bnd1.tex","bnd2.tex","bnd3.tex"])mk("main",n,b);mk("pristine","bnd.tex",b);
