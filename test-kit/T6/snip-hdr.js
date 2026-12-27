const apply=()=>page.getByRole("button",{name:"Apply",exact:true}).last().click(); const cancel=async()=>{const c=page.getByRole("button",{name:"Cancel",exact:true}).last(); if(await c.isVisible().catch(()=>0)) await c.click(); await sleep(200);};
const openEd=async()=>{ await page.getByRole("button",{name:"Edit LaTeX"}).last().click(); await page.getByLabel("Selection LaTeX").waitFor(); };
