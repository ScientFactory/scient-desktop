reset("edge/review.tex","review.tex"); await sleep(900);
log("sel:", await selectPhrase(page,"turtles moving slowly")); await docItem(page,"Local review"); log(await dock(page));
await page.getByRole("button",{name:"Add comment"}).click(); await sleep(400); log("after add:", await dock(page), "| focus", await focus(page)); await pshot(page,"30-comment-form"); log(fmt((await controls(page,960)).filter(c=>+c.box.split(",")[1]>600)));
