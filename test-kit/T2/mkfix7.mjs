import {mk} from "./lib.mjs";
const e=`\\documentclass{article}
\\newcommand{\\foo}{FOO}
\\begin{document}
Aone plain source line one
second line.

Atwo with   many   spaces inside.

   Athree indented line.

Afour with trailing spaces   
second line.

Afive line one. % comment mid
second line after comment.

Asix line one.
% full-line comment
second line after comment line.

Aseven uses \\foo{} here.

Aeight uses \\unknowncmd{arg} here.

Anine uses \\foo\\ and math $x^2$ here.

\\noindent Aten noindent text.

Aeleven tail comment. % tail

{\\itshape Atwelve group} rest.

Athirteen line\\\\broken text.
\\end{document}
`;mk("main","mess1.tex",e);mk("main","mess2.tex",e);mk("pristine","mess.tex",e);
