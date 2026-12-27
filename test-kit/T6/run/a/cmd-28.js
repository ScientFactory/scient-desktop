await settle(page); await shot(page,"27-gap-reopen"); log(diff("edge/review.tex","review.tex"), await fileStatus(page), await alerts(page));
