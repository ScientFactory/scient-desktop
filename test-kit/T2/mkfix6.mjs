import {mk} from "./lib.mjs";
const e=`\\documentclass{article}
\\usepackage{amsmath,graphicx}
\\newcommand{\\foo}{FOO}
\\begin{document}
\\section{Headone}
   Indented alpha   spaced text with trailing   
second source line. % comment one
% full-line comment two
Third line with \\foo{} and \\unknowncmd{arg} here.


Betapara one two three four.

Gammapara five six seven eight.

\\begin{itemize}
  \\item Itemone word % item comment
  \\item Itemtwo word
    % comment between items
  \\item Itemthree word
\\end{itemize}

Turnme into heading.

\\subsection{Levelhead}
Under level.

\\begin{verbatim}
  keep   this %
\\end{verbatim}

\\begin{table}[h]
  \\centering
  \\begin{tabular}{lrr}
    Acell & 1 & x \\\\ % row comment
    \\hline
    Bcell & 2 & y \\\\
  \\end{tabular}
  \\caption{Capword here.}\\label{tab:x}
\\end{table}

Omegapara end.
\\end{document}
`;for(const n of ["ed1.tex","ed2.tex","ed3.tex","ed4.tex"])mk("main",n,e);mk("pristine","ed.tex",e);
