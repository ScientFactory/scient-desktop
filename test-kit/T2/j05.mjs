import * as L from "./lib.mjs";
export default async(page,[f="move1.tex"])=>{console.log(await L.go(page,"T2-main",f));
 const sb=L.btn(page,"Show files");await sb.click();await L.wait(page,500); // hide the files column
 const d=page.getByRole("button",{name:"Show Document sidebar"}).first();await d.click();await L.wait(page,1200);
 await L.shot(page,"09-sidebar");console.log(await L.buttons(page));
 console.log(await page.evaluate(()=>[...document.querySelectorAll("*")].filter(e=>e.children.length===0&&/^Set(one|two)|^\d? ?Tabthree$/.test(e.textContent.trim())).map(e=>{const r=e.getBoundingClientRect();return e.closest("button,li,a,[role]")?.outerHTML.slice(0,260)+" @"+[r.x,r.y].map(Math.round)}).join("\n")));
};
