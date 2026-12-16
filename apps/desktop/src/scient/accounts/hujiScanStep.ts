// Only reveal the existing code. Never submit a form, follow a link, request
// another text, or read an image hidden by HUJI.
export const scanStep = String.raw`((reveal)=>{
  if(location.origin!=="https://gauth.huji.ac.il" || document.querySelector("form#frm #tz9")?.getClientRects().length)return;
  const shown=el=>el.checkVisibility({opacityProperty:true, visibilityProperty:true}) && el.getClientRects().length;
  const text=document.body?.innerText ?? "";
  const hasPin=/(?:\bPIN(?: code)?|קוד קבוע|קוד אישי)\s*[:–-]?\s*\d{4}(?!\d)/i.test(text);
  if(!hasPin && !/\bQR\b/i.test(text))return;
  const controls=Array.from(document.querySelectorAll('button, input[type=button], a, [role=button], [data-toggle=collapse], [data-bs-toggle=collapse], summary')).filter(el=>{
    if(!shown(el) || el.matches(':disabled,[aria-disabled=true],[aria-expanded=true]') || el.closest('a[href]:not([href^="#"]), [formaction], [type=submit]') || (el.form && el.type!=="button"))return false;
    const name=(el.innerText || el.value || el.getAttribute("aria-label") || "").trim().replace(/\s+/g," ");
    return /^(?:show (?:the |my )?QR(?:[ -]?code)?|(?:הצג(?:ת)?|הראה) (?:את )?(?:קוד )?(?:ה[־-]?)?QR)$/i.test(name);
  });
  const squares=Array.from(document.querySelectorAll("img,canvas,svg")).filter(el=>{
    if(!shown(el) || (el.tagName==="IMG" && !el.naturalWidth))return false;
    const {width,height}=el.getBoundingClientRect();
    return width>=96 && width<=1200 && Math.abs(width-height)<=0.2*width;
  });
  const marked=squares.filter(el=>el.closest('[id*="qr" i],[class*="qr" i],[alt*="qr" i],[src*="/qr" i]'));
  // An unlabelled square only qualifies if it appeared after revealing the QR.
  // A pre-existing logo or a hidden setup link must never enable the handoff.
  const before=globalThis.scientRevealed;
  const codes=marked.length ? marked : squares.filter(el=>before && !before.has(el));
  const qr=codes.length===1 ? codes[0] : undefined;
  if(!qr && controls.length && !before){
    if(!reveal || !hasPin || controls.length!==1)return;
    // A square campus photo above the controls is not a QR.
    controls[0].scrollIntoView({block:"center",inline:"nearest"});
    globalThis.scientRevealed=new WeakSet(squares);
    controls[0].click();
    return;
  }
  // A private trial stops the enrollment checks. Keep the same optional
  // backup in view on resize without reading or clicking anything again.
  if(qr && reveal && globalThis.scientScrolled!==qr){
    if(!globalThis.scientScrolled)window.addEventListener("resize",()=>{
      const target=globalThis.scientScrolled;
      if(target?.isConnected && shown(target))target.scrollIntoView({block:"center",inline:"nearest"});
    });
    globalThis.scientScrolled=qr;
    qr.scrollIntoView({block:"center",inline:"nearest"});
  }
  return qr;
})`;
