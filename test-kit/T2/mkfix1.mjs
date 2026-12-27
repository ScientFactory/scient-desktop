import {mk,FX} from "./lib.mjs";
const body=`\\documentclass{article}
\\usepackage{amsmath,graphicx,hyperref}
\\newcommand{\\bannerface}[1]{\\textbf{#1}}
\\newcommand{\\banner}[2]{{\\bannerface{#1}\\par}{#2\\par}}
\\newcommand*{\\starry}[1]{{\\large #1\\par}}
\\title{Titleword \\emph{inner} end}
\\author{Authorone \\and Authortwo}
\\date{}
\\begin{document}
\\maketitle
\\section{Sectionword heading}\\label{sec:a} % keep me
Plain start \\textbf{boldrunword inside} plain end.

\\banner{Bannertitle word}{Bannersub word}

\\starry{Starredarg word}

Text with \\emph{emphrunword inside} and \\footnote{Footnoteword body} after.

Linkpara \\href{https://example.org}{hrefword text} done.

\\begin{table}[h]
\\centering
\\begin{tabular}{lr}
Cellword one & 2 \\\\
\\textbf{Boldcell two} & 3 \\\\
\\end{tabular}
\\caption{Captionword of table.}\\label{tab:a}
\\end{table}

\\paragraph{Runinword heading} Text after run-in.

Last paragraph.
\\end{document}
`;
for(const n of ["enter1.tex","enter2.tex"])mk("main",n,body); mk("pristine","enter.tex",body);
