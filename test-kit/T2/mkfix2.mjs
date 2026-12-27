import {mk} from "./lib.mjs";
const t=`\\documentclass{article}
\\usepackage{graphicx}
\\title{Titleword plain}
\\author{Authorone}
\\begin{document}
\\maketitle
\\section{Plainhead}
First body text.

\\section{Labelhead}\\label{sec:b}
Second body text.

\\section{Commenthead} % a comment
Third body text.

\\subsection{Blankhead}

Fourth body text.

\\begin{table}[h]
\\centering
\\begin{tabular}{lr}
Cellword one & 2 \\\\
Rowtwo & 3 \\\\
\\end{tabular}
\\caption{Captionword of table.}\\label{tab:a}
\\end{table}

Last paragraph.
\\end{document}
`;for(const n of ["head1.tex","head2.tex"])mk("main",n,t);mk("pristine","head.tex",t);
