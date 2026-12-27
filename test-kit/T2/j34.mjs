export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);const F=h.F("unk.tex");
 console.log(await h.go2(page,"unk.tex"));await h.build(page,"26-unk");
 await page.getByText(/View details/).first().click();await h.wait(page,700);await h.shot(page,"26-unk-details");
 const row=page.getByText(/unk\.tex:\d+/).first();console.log("row",await row.innerText());await row.click();await h.wait(page,1500);await h.shot(page,"26-unk-jump");
 await h.setMode(page,"Visual");await h.wait(page,1500);await h.S(page,F,"Visual still edits after a failed build",async()=>{await h.caretAny(page,"Tail",-1);await page.keyboard.type("X");});
};
