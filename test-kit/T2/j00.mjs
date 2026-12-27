import * as L from "./lib.mjs";
export default async(page,[f="head2.tex"])=>{console.log(await L.go(page,"T2-main",f));await L.shot(page,"j00");await L.btn(page,"Show files").click();await L.wait(page,900);await L.shot(page,"j00-files");};
