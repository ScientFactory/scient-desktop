// Only reveal the existing code. Never submit a form, follow a link, request
// another text, or read an image hidden by HUJI.
export const scanStep = String.raw`((reveal)=>{
  if(location.origin!=="https://gauth.huji.ac.il")return;
  const shown=el=>el.checkVisibility({opacityProperty:true, visibilityProperty:true}) && el.getClientRects().length;
  const clean=s=>(s??"").replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,"").trim().replace(/\s+/g," ");
  const text=clean(document.body?.innerText);
  const pins=[...new Set(Array.from(text.matchAll(/(?:\bPIN(?: code)?|קוד קבוע|קוד אישי)\s*[:–-]?\s*(\d{4})(?!\d)/gi),m=>m[1]))];
  const id=document.querySelector("form#frm #tz9");
  const scan=/\bscan (?:the )?QR\b|סר[יק]\S* (?:את )?(?:קוד )?(?:ה[־-]?)?QR/i;
  const headingPresent=scan.test(text);
  const stage=pins.length>0 || headingPresent;
  // Only look at field labels and metadata. The first page also mentions
  // verification, but it has no input for a code yet.
  if(!stage){
    const codeField=Array.from(document.querySelectorAll('input')).find(el=>{
      if(el===id || el.id==="email" || el.readOnly || el.matches(":disabled") ||
         !["text","tel","number","password"].includes(el.type) || !shown(el))return false;
      const label=clean([el.autocomplete,el.name,el.id,el.placeholder,el.getAttribute("aria-label"),
        ...Array.from(el.labels??[],l=>l.textContent)].join(" "));
      return /one-time-code|verification[ _-]*code|sms|otp|\bcode\b|קוד (?:אימות|אישור)|קוד שנשלח/i.test(label);
    });
    if(codeField){
      // Make native one-time-code suggestions available on supported systems.
      // Leave the user's edits and focus alone on subsequent checks.
      if(reveal && globalThis.scientVerification!==codeField){
        globalThis.scientVerification=codeField;
        const hint=codeField.getAttribute("autocomplete")?.trim().toLowerCase();
        if(!hint || hint==="on")codeField.autocomplete="one-time-code";
        codeField.scrollIntoView?.({block:"center",inline:"nearest"});
        if(document.activeElement===document.body || document.activeElement===id ||
           document.activeElement?.matches("button,input[type=submit]"))codeField.focus({preventScroll:true});
      }
      return "verification";
    }
  }
  // A read-only summary of the ID is not an active enrollment form.
  // Require both scan instructions and one unambiguous PIN to make that distinction.
  if(id && shown(id)){
    if(!stage)return "details";
    if(!(id.readOnly || id.disabled))return "id-editable";
    if(!headingPresent)return "id-no-heading";
    if(pins.length!==1)return "id-pin-count";
  }
  if(!stage && !/\bQR\b/i.test(text))return "unrecognized";
  const matches=Array.from(document.querySelectorAll('button, input[type=button], input[type=submit], a, [role=button], [data-toggle=collapse], [data-bs-toggle=collapse], summary, .btn, [onclick]')).filter(el=>{
    if(!shown(el))return false;
    const name=clean(el.innerText || el.value || el.getAttribute("aria-label"));
    return /^(?:show (?:the |my )?QR(?:[ -]?code)?|(?:הצג(?:ת)?|הראה) (?:את )?(?:קוד )?(?:ה[־-]?)?QR)$/i.test(name);
  });
  // A styled wrapper and its button describe the same action. Ignore the
  // wrapper, but leave separate actions and submit controls to the person.
  const controls=matches.filter(parent=>!matches.some(child=>parent!==child && parent.contains(child)));
  const squares=Array.from(document.querySelectorAll("img,canvas,svg")).filter(el=>{
    if(!shown(el) || (el.tagName==="IMG" && !el.naturalWidth))return false;
    const {width,height}=el.getBoundingClientRect();
    return width>=96 && width<=1200 && Math.abs(width-height)<=0.2*width;
  });
  const marked=squares.filter(el=>el.closest('[id*="qr" i],[class*="qr" i],[alt*="qr" i],[src*="/qr" i]'));
  // Record what was visible before either Scient or the person reveals the QR.
  // A new image takes precedence over existing icons below the scan heading.
  const before=globalThis.scientBeforeQr;
  const fresh=before ? squares.filter(el=>!before.has(el)) : [];
  let codes=marked.length ? marked : fresh;
  if(reveal && stage && !before)globalThis.scientBeforeQr=new WeakSet(squares);
  // A manual reveal can also load a new document. If Show QR is still
  // present, check an existing square just once before trying the control.
  const heading=()=>Array.from(document.querySelectorAll("h1,h2,h3,h4,[role=heading]")).find(el=>shown(el)&&scan.test(clean(el.innerText)));
  if(!codes.length && (!controls.length || (!before && pins.length===1))){
    const title=heading();
    const below=title && squares.filter(el=>title.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING);
    if(below?.length===1)codes=below;
  }
  const qr=codes.length===1 ? codes[0] : undefined;
  if(!qr && reveal && stage){
    const control=controls.length===1 ? controls[0] : undefined;
    // The large header photo can finish loading after the first scroll.
    // Recenter once if layout pushes the action away, never on user scroll alone.
    const target=control??heading();
    if(target){
      const rect=target.getBoundingClientRect();
      const top=Math.round(rect.top+window.scrollY);
      const prev=globalThis.scientShowControl;
      if(prev?.target!==target || (!prev.adjusted && Math.abs(prev.top-top)>8 &&
         (rect.top<0 || rect.bottom>window.innerHeight))){
        globalThis.scientShowControl={target,top,adjusted:prev?.target===target};
        target.scrollIntoView({block:"center",inline:"nearest"});
      }
    }
    if(!codes.length && control && pins.length===1 && !globalThis.scientRevealed &&
       !control.closest('a[href]:not([href^="#"]),label,[formaction],[type="submit" i],[type="reset" i],:disabled,[aria-disabled=true],[aria-expanded=true]') &&
       !control.querySelector('button,input,a,select,textarea') &&
       (!control.form || control.type==="button" || control.matches("button:not([type])"))){
      globalThis.scientRevealed=true;
      // An untyped button inside HUJI's form would otherwise submit it.
      if(control.form || control.closest("a[href]"))
        control.addEventListener("click",event=>event.preventDefault(),{capture:true,once:true});
      control.click();
    }
    if(codes.length>1)return "multiple-images";
    if(globalThis.scientRevealed)return "reveal-requested";
    if(!controls.length)return "no-control";
    if(pins.length!==1)return "pin-unclear";
    if(!control)return "multiple-controls";
    if(control.matches('[type="submit" i]'))return "submit-control";
    if(control.closest('a[href]:not([href^="#"])'))return "link-control";
    return "manual-reveal";
  }
  if(qr && reveal && globalThis.scientScrolled!==qr){
    if(!globalThis.scientScrolled)window.addEventListener("resize",()=>{
      const target=globalThis.scientScrolled;
      if(target?.isConnected && shown(target))target.scrollIntoView({block:"center",inline:"nearest"});
    });
    globalThis.scientScrolled=qr;
    qr.scrollIntoView({block:"center",inline:"nearest"});
  }
  if(qr)return {qr,pin:pins.length===1?pins[0]:undefined};
  return "unrecognized";
})`;
