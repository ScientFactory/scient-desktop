#!/bin/zsh
cd /Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/T5/_build
b(){ ( cd $1; s=$(date +%s); perl -e 'alarm 240; exec @ARGV' tectonic -k --keep-logs $2 > build.out 2>&1 < /dev/null; echo "$1 rc=$? $(( $(date +%s)-s ))s $(pdfinfo ${2%.tex}.pdf 2>/dev/null | grep Pages)" ) }
b math_0211159 main.tex; b 1802.03426 main.tex; b 1706.03762 ms.tex; b 2010.11929 main.tex; b 2303.08774 main.tex; b 1207.7214 TheATLASJulyPaper.tex; b 1412.6980 arxiv.tex
