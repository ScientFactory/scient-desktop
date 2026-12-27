import {mk} from "./lib.mjs";
mk("main","find1.tex",`\\documentclass{article}
\\usepackage{amsmath}
\\begin{document}
\\section{Heading needle}
A statistically \\textbf{significant} result was found, and an \\emph{italic} phrase here.

Inline code \\texttt{codeword} and link \\href{https://example.org}{linkedword} text. Source
broken phrase over lines. Accented caf\\'e and dash 1--2.

Formula $x_{mathword} + \\alpha$ here. Footnote\\footnote{Footnoteneedle text.} end.

\\begin{table}[h]
\\centering
\\begin{tabular}{lr}
Cellneedle one & 2 \\\\
\\end{tabular}
\\caption{Captionneedle of table.}
\\end{table}

\\begin{verbatim}
verbneedle raw
\\end{verbatim}

שלום עולם וכל השאר.

Replaceme one, Replaceme two \\textbf{Replaceme} three.
\\end{document}
`);
mk("main","ins1.tex",`\\documentclass{article}
% preamble comment
\\begin{document}
\\section{Inserts}
Onepara here. % c1

Twopara here.

Threepara here.

Fourpara here.
\\end{document}
`);
mk("main","misc1.tex",`\\documentclass{article}
\\usepackage{amsmath,fancyvrb,listings}
\\begin{document}
\\section{Misc}
Before bv.

\\begin{BVerbatim}
\\end{document}
\\end{BVerbatim}

Afterbv text.

\\begin{lstlisting}
code % \\input{x}
\\end{lstlisting}

Afterlst text.

\\newcommand{\\late}{LATE}

Afterdef text \\late.

\\iffalse
hidden words
\\fi

Afteriffalse text with \\late.

\\[ x% note
+ y \\]

Lastone text.
\\end{document}
after end
`);
