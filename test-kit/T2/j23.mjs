export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);
 const txt=async()=>(await h.visual(page).innerText()).replace(/\n+/g," / ").slice(0,700);
 for(const f of ["numC","numD","numE"]){await h.go2(page,`num/${f}.tex`,{settle:1800});await h.revive(page,"open");if(f!=="numC")console.log(`\n${f} before build: `+await txt());
  await h.build(page,"19-"+f+"-pdf");await h.btn(page,"Visual").click();await h.wait(page,2200);console.log(`${f} after build:  `+await txt());await h.shot(page,"19-"+f+"-after");}
};
