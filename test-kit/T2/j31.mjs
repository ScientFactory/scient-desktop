export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);
 await h.go2(page,"multi/main.tex",{settle:4000});await h.revive(page,"open");await h.sidebar(page,false);await page.evaluate(()=>document.querySelector(".ProseMirror.scient-latex-visual-document").scrollIntoView());await h.wait(page,2500);await h.shot(page,"23-title-overlap");
 await h.build(page,"23-pdf2");console.log("PDF TEXT",(await page.evaluate(()=>[...document.querySelectorAll(".textLayer")].map(e=>e.innerText).join(" / "))).replace(/\n+/g," ").slice(0,900));
 await h.btn(page,"Visual").click();await h.wait(page,3500);console.log("VISUAL AFTER",(await h.visual(page).innerText()).replace(/\n+/g," / ").slice(150));await h.shot(page,"23-after2");
 console.log(await h.go2(page,"multi/chapters/intro.tex",{settle:3500}));await h.revive(page,"open chapter");await h.shot(page,"24-chapter-alone");console.log("CHAPTER ALONE",(await h.visual(page).innerText().catch(()=>"no visual")).replace(/\n+/g," / ").slice(0,600));console.log(await h.toasts(page));
};
