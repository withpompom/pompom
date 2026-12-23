/**
 * The bookmark's script for the hard-sites harness (docs/clip-bookmark-plan.md, sections 3 and 8).
 * A prototype, not Pompom's code: the build writes its own and reruns the harness against it.
 * The harness's one difference: its note on the page uses an open shadow root, so Playwright can read it.
 */
export function bookmarkScript(origin: string, installation: string): string {
  return `(()=>{const O=${JSON.stringify(origin)},I=${JSON.stringify(installation)},B=s=>new Blob([s]).size;
const N=(t,ms)=>{const h=document.createElement("div");h.setAttribute("data-pompom-note","");const r=h.attachShadow({mode:"open"});const d=document.createElement("div");d.textContent=t;Object.assign(d.style,{position:"fixed",top:"16px",right:"16px",zIndex:"2147483647",background:"#fff",color:"#222",font:"14px system-ui,sans-serif",padding:"10px 14px",borderRadius:"8px",boxShadow:"0 2px 12px rgba(0,0,0,.25)",maxWidth:"320px"});r.append(d);(document.body||document.documentElement).append(h);setTimeout(()=>h.remove(),ms)};
const w=window.open(O+"/#/clip?for="+encodeURIComponent(I),"pompom-clip-"+Math.random().toString(36).slice(2),"popup,width=480,height=640,top=40,left="+Math.max(0,screen.availWidth-520));
if(!w){N("Your browser blocked Pompom's window. Allow pop-ups for this site, then click Clip to Pompom again.",6e3);return}
let s=String(getSelection()||"");while(B(s)>204800)s=s.slice(0,Math.floor(s.length*.9));
const h=document.documentElement.outerHTML,m={pompom:1,kind:"page",url:location.href,base:document.baseURI,title:document.title,selection:s};if(B(h)<=10485760)m.html=h;
const t=setTimeout(()=>N("Pompom has not answered yet. If Pompom is not running, start it, then click again. If its window asks you to sign in, sign in there.",1e4),8e3);
const L=e=>{const d=e.data;if(e.source!==w||e.origin!==O||!d||d.pompom!==1||d.kind!=="ready"||typeof d.nonce!=="string")return;removeEventListener("message",L);clearTimeout(t);clearTimeout(u);m.nonce=d.nonce;w.postMessage(m,O)};
addEventListener("message",L);const u=setTimeout(()=>removeEventListener("message",L),3e5)})()`;
}

/**
 * The size the plan holds the bookmark to (section 3: under 2 KB), as a `javascript:` address:
 * encoded only where an address must be (%, spaces, line breaks, quotes, angle brackets), as
 * browsers keep a dragged bookmark; and fully percent-encoded, the worst case.
 */
export function bookmarkBytes(
  origin: string,
  installation: string,
): { minimal: number; full: number } {
  const script = bookmarkScript(origin, installation);
  const minimal = script.replace(
    /[%\s"<>`]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
  return {
    minimal: Buffer.byteLength(`javascript:${minimal}`),
    full: Buffer.byteLength(`javascript:${encodeURIComponent(script)}`),
  };
}
