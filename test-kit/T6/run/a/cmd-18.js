// zoom shortcut twice: caret in text, then focus on toolbar
const alt=async(tag)=>{ const a=await zl(page); await page.keyboard.press("Alt+ArrowUp"); await sleep(350); const b=await zl(page); await page.keyboard.press("Alt+ArrowDown"); await sleep(350); log(tag,a,"->",b,"->",await zl(page),"|",await focus(page)); };
await clickAt(page,"Second paragraph mentions turtles",17); await alt("caret in text"); 
await page.getByRole("button",{name:/^Zoom in/}).first().focus(); await alt("focus on zoom button");
await page.getByRole("button",{name:/^Zoom in/}).first().hover(); await sleep(900); await page.screenshot({path:SH+"15-tip-zoom.png",clip:{x:1100,y:80,width:400,height:100}});
