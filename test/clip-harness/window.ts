/**
 * The prototype clip window, `#/clip`, served by the harness's own stand-in for Pompom
 * (docs/clip-bookmark-plan.md, sections 3 and 4). Throwaway: the build writes the real one in
 * apps/web and the harness reruns against it. `window.__clip` is the harness's view of its state.
 */
export function clipWindowPage(installation: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Pompom clip (harness prototype)</title></head>
<body style="font:14px system-ui,sans-serif;margin:16px"><p id="status">Loading…</p><p id="from"></p><p id="extra"></p>
<script>
(() => {
  const ORIGIN = location.origin, INST = ${JSON.stringify(installation)};
  const C = (window.__clip = { state: "waiting", log: [], reloaded: new URLSearchParams(location.search).has("r") });
  const status = document.getElementById("status"), extra = document.getElementById("extra");
  const say = (t) => { status.textContent = t; C.log.push(t); };
  const COOP = "This site does not let Pompom receive the page. Copy its address, then paste it into Pompom's command bar.";
  const opener = window.opener;
  const ourHash = location.hash;
  let t20, t300, nonce;
  const end = (t) => { if (t) say(t); C.state = "closed"; removeEventListener("message", onMessage); clearTimeout(t20); clearTimeout(t300); };
  addEventListener("hashchange", () => { if (location.hash !== ourHash) { C.closedByHash = true; end("Closed: the address changed"); window.close(); } });
  const KEYS = ["base", "kind", "nonce", "pompom", "selection", "title", "url"];
  const LIMIT = { url: 8192, base: 8192, title: 1000, selection: 204800, html: 10485760 };
  const bytes = (s) => new Blob([s]).size;
  function shape(d) {
    if (!d || typeof d !== "object" || Array.isArray(d)) return "not an object";
    const want = "html" in d ? [...KEYS, "html"].sort() : KEYS;
    if (Object.keys(d).sort().join() !== want.join()) return "fields";
    if (d.pompom !== 1 || d.kind !== "page" || d.nonce !== nonce) return "kind or nonce";
    for (const f of ["url", "base", "title", "selection", "html"]) {
      if (!(f in d)) continue;
      if (typeof d[f] !== "string") return f + " type";
      const n = f === "selection" || f === "html" ? bytes(d[f]) : d[f].length;
      if (n > LIMIT[f]) return f + " size";
    }
    return null;
  }
  function web(u) {
    try { const x = new URL(u); return (x.protocol === "http:" || x.protocol === "https:") && !x.username && !x.password ? x : null; }
    catch { return null; }
  }
  async function onMessage(e) {
    if (C.state !== "ready") return;
    if (e.source !== opener) { C.log.push("ignored: not the opener"); return; }
    if (e.origin === ORIGIN) { e.source.postMessage({ pompom: 1, kind: "received" }, e.origin); return end("This is Pompom already."); }
    if (e.origin === "null") { e.source.postMessage({ pompom: 1, kind: "received" }, "*"); return end("Pompom cannot tell where this page came from. Copy its address, then paste it into Pompom's command bar."); }
    const why = shape(e.data);
    if (why) { C.log.push("refused: " + why); return; }
    const d = e.data, url = web(d.url), base = web(d.base);
    if (!url || !base) return end("Pompom can clip web pages only.");
    if (url.origin !== e.origin) { C.log.push("refused: origin " + e.origin + " is not " + url.origin); return; }
    C.state = "taken"; removeEventListener("message", onMessage); clearTimeout(t20); clearTimeout(t300);
    e.source.postMessage({ pompom: 1, kind: "received" }, e.origin);
    const body = { url: d.url, base: d.base, title: d.title, selection: d.selection };
    if ("html" in d) body.html = d.html; else body.part = true;
    let json = JSON.stringify(body);
    if (bytes(json) > 15728640) { delete body.html; body.part = true; json = JSON.stringify(body); }
    say("Received");
    try {
      const r = await fetch("/api/clip", { method: "POST", headers: { "content-type": "application/json" }, body: json });
      C.answer = await r.json();
      document.getElementById("from").textContent = "From " + url.host;
      say(r.ok ? (body.part ? "The page was too large to keep whole." : "Kept") : C.answer.message);
    } catch (err) { say("Sending failed: " + err); }
    C.state = "closed";
  }
  async function start() {
    if (!location.hash.startsWith("#/clip")) { say("Pompom (another screen)"); return; }
    const p = new URLSearchParams(location.hash.slice(location.hash.indexOf("?") + 1));
    if (p.get("for") !== INST) return end("This bookmark is for another person's Pompom on this computer. Open your own Pompom, go to Settings, and drag a new Clip to Pompom to the bookmarks bar.");
    if (!opener) return end(COOP);
    let s = {};
    try { s = await (await fetch("/api/status", { credentials: "same-origin" })).json(); } catch {}
    if (C.firstStatus === undefined) C.firstStatus = !!s.signedIn;
    if (!s.signedIn) {
      if (!C.reloaded) { location.replace(location.pathname + "?r=1" + location.hash); return; }
      C.state = "signed-out";
      say("You are signed out of Pompom in this browser. Sign in here, and the clip carries on.");
      setTimeout(() => { if (C.state === "signed-out") { extra.textContent = "If this is a private window, Pompom cannot sign in here. Copy the page's address, then paste it into Pompom's command bar in a window where you are signed in."; C.log.push(extra.textContent); } }, 10000);
      // The sign-in from another tab: a storage event where the engine sends one (WebKit did not to
      // this window in the harness), and a check every 3 seconds and on focus as well.
      const again = () => { if (C.state === "signed-out") { C.state = "waiting"; clearInterval(poll); start(); } };
      const check = async (e) => {
        if (e) C.log.push("heard: " + e.type);
        if (C.state !== "signed-out") return clearInterval(poll);
        try { if ((await (await fetch("/api/status", { credentials: "same-origin" })).json()).signedIn) again(); } catch {}
      };
      addEventListener("storage", check);
      addEventListener("focus", check);
      const poll = setInterval(check, 3000);
      return;
    }
    nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join("");
    C.state = "ready";
    addEventListener("message", onMessage);
    opener.postMessage({ pompom: 1, kind: "ready", nonce }, "*");
    say("Waiting for the page…");
    t20 = setTimeout(() => { if (C.state === "ready") say(COOP); }, 20000);
    t300 = setTimeout(() => { if (C.state === "ready") end("This clip waited too long. Click Clip to Pompom again."); }, 300000);
  }
  start();
})();
</script></body></html>`;
}
