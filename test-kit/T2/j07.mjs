export default async(page,[f="move1.tex"])=>{const h=await import("./h.mjs?"+Date.now());console.log(await h.go2(page,f));await h.sidebar(page);await h.shot(page,"09-sidebar");
console.log(await h.buttons(page));
const s=page.getByText("Setone",{exact:true});const n=await s.count();for(let i=0;i<n;i++)console.log(i,JSON.stringify(await s.nth(i).boundingBox()),await s.nth(i).evaluate(e=>e.closest("button,li,[role]")?.outerHTML.slice(0,300)));
};
