// A stand-in for the Dock app's window copy (docs/dock-step2-plan.md, 2.2): a small Node program,
// run as `node <file> <log> <mode>`, that speaks the helper's frames, says hello and `ready`, logs
// every frame it is sent, and answers each request with ok. Modes: "normal"; "exit" (ends after
// 30 ms); "old" (says hello as another version); "received" (sends an open of the file named
// third, with the own-act mark); "unmarked" (the same open, marked as another program's); "quit"
// (says quit-asked and ends at once); "received-quit" (an open, then quit-asked, then ends at once);
// "flood" (200 opens at once); "stage" (asks room for two files and stages them, below); "stage-kinds"
// (files of each kind for the Dock's admission and a repeat, below); "stage-later" (its text file
// only once <log>.go is there); "staging-held"
// (a stage-ask and a staged at once, for the peer check); "mute" (ends its output after 50 ms and keeps running); "shows" (answers show as shown in its window);
// "signin" (on sign-in, posts the code to the address it was given, trusting the authority in the
// file named third, logs the answer and the cookie's attributes, then tries the same code in an
// address and again with Origin null, and logs those answers); "signin-ends" (redeems the code,
// logs the session's cookie and header, then answers that the page ended before it showed);
// "signin-silent" (the same, then never answers the sign-in; answers show as shown);
// "signin-tab" (redeems the code as "signin-ends" does and answers signed in; answers show naming
// the tab written in <log>.tab, or first that no window is signed in while <log>.out is there);
// "quit-after-token" (once given its token, says quit-asked and ends);
// "slow-token" (answers attach-token only after 600 ms); "keeps" (told quit, answers that the
// user kept unsaved words, and stays); "quit-mute" (told quit, never answers).
// "titles": names the notes in <log>.titles (JSON [[window, path], ...]) once that file is there,
// logs each title it is sent ("title <window> <revision> <title>") and each answer it gives
// ("title-answered <revision> <ms>"); "titles-slow" answers each only after 800 ms; "titles-mute"
// never answers one (3.3). In the titles modes also (3.2, option b): when <log>.links is there
// (JSON [[window, url], ...]), it is removed and each is sent as "link-asked" (numbered 1, 2...); each "open-link-ok"
// it is sent is logged ("open-link-ok <window> <url>"). And (5.1 to 5.4): each Dock menu list is
// logged ("menu <list> <kind>:<title>|...") and answered as titles are ("menu-answered <list>
// <ms>"); when <log>.choose is there, it is removed and the entry of that title in the next list
// is chosen ("menu-chosen"), or, for "bogus", an id the list never held.
// In "signin-tab" mode also (3.9): when <log>.signed-out is there, it is removed and the copy says
// its window was signed out ("signed-out"); when <log>.asked is there, it is removed and the copy
// says its Sign in was pressed ("sign-in-asked").
// And (4.4): when <log>.received is there (JSON paths, or JSON objects each an open's fields), it
// is removed and sent as an open of the user's own act (or as each object says); when <log>.drop is there (JSON fields), it is removed and sent as "dropped".
// "state": on the state push, sends a burst and closes slot 0; "bad-state": sends an unknown field;
// "state-end": writes its final state and ends the pipe at once.
// Every mode keeps a token it is given (`attach-token`, logged as "token <token>") and, when its
// input ends, comes back over the control socket named fourth (2.6): it tries every 100 ms, logs
// "attach <status>", and on 101 says hello and ready again on the socket and goes on answering
// there; refused (403), it logs it and ends. Told `retire`, it answers and ends; told `quit` (2.7),
// it answers and ends too, unless its mode says otherwise.
// Its `ready` names its code (6.2) when <log>.code is there, as that file says. Told `retire` with
// `keep` (6.2), it answers, logs "retire keep" and drops its token; in "windows" mode it stays until
// <log>.closed is there (its windows closed), otherwise it ends at once (no window open).
export const STAND_IN = `
const { appendFileSync } = require("node:fs");
// A JSON signal file read whole: null while it is still being written (seen empty or cut short),
// so it is tried again on the next tick and never ends the stand-in (Stream D's triage of the Dock
// window tests' recurring misses, 2 December 2026).
const notReady = new Set();
const readSignal = (file) => {
  try {
    return JSON.parse(require("node:fs").readFileSync(file, "utf8"));
  } catch {
    // Said once per file, so a test can wait until an unfinished signal has been seen.
    if (!notReady.has(file)) appendFileSync(log, "signal not ready " + file.slice(log.length) + "\\n");
    notReady.add(file);
    return null;
  }
};
const net = require("node:net");
const [log, mode, path, socketPath] = process.argv.slice(2);
let out = process.stdout;
// As the real copy ignores SIGPIPE: a write to a server gone closes the channel, never ends the copy.
process.stdout.on("error", () => {});
let token;
const frame = (x) => {
  const body = Buffer.from(JSON.stringify(x));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  out.write(Buffer.concat([head, body]));
};
// Its own code's hash in its ready event (6.2), when the test names one.
const readyFields = () => {
  const f = log + ".code";
  return require("node:fs").existsSync(f) ? { code: require("node:fs").readFileSync(f, "utf8").trim() } : {};
};
let held = Buffer.alloc(0);
const kindsAsk = {};
const onData = (c) => {
  held = Buffer.concat([held, c]);
  while (held.length >= 4 && held.length >= 4 + held.readUInt32BE(0)) {
    const f = JSON.parse(held.subarray(4, 4 + held.readUInt32BE(0)).toString());
    held = held.subarray(4 + held.readUInt32BE(0));
    appendFileSync(log, JSON.stringify(f) + "\\n");
    if (f.pompom === "hello" && f.retire) process.exit(0);
    if (f.op === "window-state" && ["state", "bad-state", "state-end"].includes(mode)) {
      const state = { slot: 0, x: 10, y: 20, width: 900, height: 700, zoom: 1.5, screen: "stand-in" };
      if (mode === "bad-state") frame({ v: 1, ev: "window-state", fields: { ...state, extra: true } });
      else {
        for (let x = 10; x <= 30; x++) frame({ v: 1, ev: "window-state", fields: { ...state, x } });
        frame({ v: 1, ev: "window-closed", fields: { slot: 0 } });
        if (mode === "state-end") {
          frame({ v: 1, ev: "window-state", fields: { ...state, x: 31 } });
          process.stdout.end();
          continue;
        }
      }
    }
    // "stage" (4.2): each room given is written into the staging folder beside the log's machine
    // folder (<log without .log>-machine/window-staging/<id>) and told as staged: ask 1 with its
    // true digest, ask 2 with another's (a file changed after it was written).
    if (f.op === "stage-id" && mode === "stage" && typeof f.fields.id === "string") {
      const fs = require("node:fs");
      const bytes = Buffer.from("hello from the Dock");
      fs.writeFileSync(log.replace(/.log$/, "-machine") + "/window-staging/" + f.fields.id, bytes, { mode: 0o600 });
      const told = f.fields.ask === 1 ? bytes : Buffer.from("something else");
      const sha256 = require("node:crypto").createHash("sha256").update(told).digest("hex");
      frame({ v: 1, ev: "staged", fields: { id: f.fields.id, length: bytes.length, sha256 } });
    }
    // "stage-kinds" (4.3): ask 1 a Markdown file, ask 2 a file of no capture's kind, ask 3 a text
    // file, each staged with its true digest; once ask 3 is answered, the same text again (ask 4).
    if (f.op === "stage-id" && (mode === "stage-kinds" || mode === "stage-later") && typeof f.fields.id === "string") {
      const fs = require("node:fs");
      const bytes =
        f.fields.ask === 2
          ? Buffer.from([0, 1, 255, 254])
          : f.fields.ask === 5
            ? Buffer.from("Another list here!!")
            : Buffer.from("A list for Saturday");
      fs.writeFileSync(log.replace(/.log$/, "-machine") + "/window-staging/" + f.fields.id, bytes, { mode: 0o600 });
      kindsAsk[f.fields.id] = f.fields.ask;
      const sha256 = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
      frame({ v: 1, ev: "staged", fields: { id: f.fields.id, length: bytes.length, sha256 } });
    }
    if (f.op === "stage-done" && (mode === "stage-kinds" || mode === "stage-later") && kindsAsk[f.fields.id] === 3)
      frame({ v: 1, ev: "stage-ask", fields: { ask: 4, size: 19, name: "List.txt" } });
    if (f.op === "attach-token") {
      token = f.fields.token;
      appendFileSync(log, "token " + token + "\\n");
      // "slow-token": the answer comes only after 600 ms, as from a main thread held by a question.
      if (mode === "slow-token") {
        setTimeout(() => frame({ v: 1, id: f.id, ok: true, fields: {} }), 600);
        continue;
      }
      // "quit-after-token": attached, then the user's Quit: says quit-asked and ends (6.1).
      if (mode === "quit-after-token") {
        frame({ v: 1, id: f.id, ok: true, fields: {} });
        frame({ v: 1, ev: "quit-asked", fields: {} });
        setTimeout(() => process.exit(0), 200);
        continue;
      }
    }
    if (f.op === "title" && mode.startsWith("titles")) {
      appendFileSync(log, "title " + f.fields.window + " " + f.fields.revision + " " + f.fields.title + "\\n");
      if (mode === "titles-mute") continue;
      const answer = () => {
        appendFileSync(log, "title-answered " + f.fields.revision + " " + Date.now() + "\\n");
        frame({ v: 1, id: f.id, ok: true, fields: {} });
      };
      if (mode === "titles-slow") setTimeout(answer, 800);
      else answer();
      continue;
    }
    if (f.op === "menu-list" && mode.startsWith("titles")) {
      const items = f.fields.items || [];
      appendFileSync(log, "menu " + f.fields.list + " " + items.map((i) => i.kind + ":" + i.title).join("|") + "\\n");
      const fs = require("node:fs");
      if (fs.existsSync(log + ".choose")) {
        const want = fs.readFileSync(log + ".choose", "utf8").trim();
        const it = want === "bogus" ? { id: "zzzzzzzzzz" } : items.find((i) => i.title === want);
        if (it) {
          fs.rmSync(log + ".choose");
          frame({ v: 1, ev: "menu-chosen", fields: { list: f.fields.list, id: it.id } });
        }
      }
      if (mode === "titles-mute") continue;
      const answer = () => {
        appendFileSync(log, "menu-answered " + f.fields.list + " " + Date.now() + "\\n");
        frame({ v: 1, id: f.id, ok: true, fields: {} });
      };
      if (mode === "titles-slow") setTimeout(answer, 800);
      else answer();
      continue;
    }
    if (f.op === "open-link-ok" && mode.startsWith("titles")) {
      appendFileSync(log, "open-link-ok " + f.fields.window + " " + f.fields.url + "\\n");
      frame({ v: 1, id: f.id, ok: true, fields: {} });
      continue;
    }
    if (f.op === "quit" && mode === "keeps") {
      frame({ v: 1, id: f.id, ok: false, fields: { reason: "kept" } });
      continue;
    }
    if (f.op === "quit" && mode === "quit-mute") continue;
    if (f.op === "retire" && f.fields.keep === true) {
      frame({ v: 1, id: f.id, ok: true, fields: {} });
      appendFileSync(log, "retire keep\\n");
      token = undefined;
      if (mode !== "windows") setTimeout(() => process.exit(0), 20);
      else {
        const closed = setInterval(() => {
          if (!require("node:fs").existsSync(log + ".closed")) return;
          clearInterval(closed);
          process.exit(0);
        }, 50);
      }
      continue;
    }
    if (f.op === "retire" || f.op === "quit") {
      frame({ v: 1, id: f.id, ok: true, fields: {} });
      setTimeout(() => process.exit(0), 20);
      continue;
    }
    if (f.op === "sign-in" && mode === "signin") {
      signIn(f);
      continue;
    }
    if (f.op === "sign-in" && (mode === "signin-ends" || mode === "signin-silent" || mode === "signin-tab")) {
      signInEnds(f);
      continue;
    }
    // "signin-tab": shown, naming the tab written in <log>.tab (absent: no name); its first show
    // answers that no window is signed in when <log>.out says so.
    if (f.op === "show" && mode === "signin-tab") {
      const fs = require("node:fs");
      if (fs.existsSync(log + ".out")) {
        fs.rmSync(log + ".out");
        frame({ v: 1, id: f.id, ok: false, fields: { reason: "not-signed-in" } });
        continue;
      }
      const tab = fs.existsSync(log + ".tab") ? fs.readFileSync(log + ".tab", "utf8").trim() : undefined;
      frame({ v: 1, id: f.id, ok: true, fields: tab ? { shown: true, tab } : { shown: true } });
      continue;
    }
    if (f.op) frame({ v: 1, id: f.id, ok: true, fields: f.op === "show" && (mode === "shows" || mode === "signin-silent") ? { shown: true } : {} });
  }
};
process.stdin.on("data", onData);
process.stdin.on("end", () => {
  appendFileSync(log, "stdin ended\\n");
  if (token && socketPath) setTimeout(comeBack, 100);
});
// Back over the control socket with the token, as the copy does after a restart.
function comeBack() {
  const s = net.connect(socketPath);
  s.on("error", () => setTimeout(comeBack, 100));
  s.on("connect", () => {
    s.write("POST /control/window/attach HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: Upgrade\\r\\nUpgrade: pompom-window\\r\\nX-Pompom-Token: " + token + "\\r\\nX-Pompom-Pid: " + process.pid + "\\r\\nContent-Length: 0\\r\\n\\r\\n");
    let head = Buffer.alloc(0);
    const onHead = (c) => {
      head = Buffer.concat([head, c]);
      const end = head.indexOf("\\r\\n\\r\\n");
      if (end < 0) return;
      s.off("data", onHead);
      const status = head.subarray(9, 12).toString();
      appendFileSync(log, "attach " + status + "\\n");
      if (status === "503") { s.destroy(); return setTimeout(comeBack, 100); }
      if (status !== "101") process.exit(0);
      out = s;
      held = Buffer.alloc(0);
      s.on("data", onData);
      s.on("end", () => {
        appendFileSync(log, "socket ended\\n");
        setTimeout(comeBack, 100);
      });
      frame({ pompom: "hello", v: 2, side: "window", retire: false });
      frame({ v: 1, ev: "ready", fields: readyFields() });
      const rest = head.subarray(end + 4);
      if (rest.length) onData(rest);
    };
    s.on("data", onHead);
  });
}
function signIn(f) {
  const https = require("node:https");
  const ca = require("node:fs").readFileSync(path, "utf8");
  const at = new URL(f.fields.address);
  const ask = (method, where, headers, body) =>
    new Promise((done) => {
      const req = https.request(
        { host: "127.0.0.1", port: at.port, path: where, method, servername: at.hostname, ca,
          headers: { host: at.host, ...headers }, agent: false },
        (res) => { res.resume(); res.on("end", () => done(res)); },
      );
      req.on("error", (e) => done({ statusCode: "error " + e.message, headers: {} }));
      req.end(body);
    });
  (async () => {
    const json = { "content-type": "application/json", origin: at.origin };
    const nulled = await ask("POST", "/signin", { ...json, origin: "null" }, JSON.stringify({ code: f.fields.code }));
    appendFileSync(log, "null-origin " + nulled.statusCode + "\\n");
    const posted = await ask("POST", "/signin", json, JSON.stringify({ code: f.fields.code }));
    const cookie = String(posted.headers["set-cookie"] || "").split(";").slice(1).map((x) => x.trim()).join(";");
    appendFileSync(log, "signin " + posted.statusCode + " " + cookie + "\\n");
    const again = await ask("GET", "/signin?code=" + encodeURIComponent(f.fields.code), {});
    appendFileSync(log, "in-address " + again.statusCode + "\\n");
    frame({ v: 1, id: f.id, ok: true, fields: {} });
  })();
}
// Redeems the code as a window would, logs the session's cookie and header ("redeemed <cookie>
// <header>"), then answers as a window whose page ended before it showed.
function signInEnds(f) {
  const https = require("node:https");
  const ca = require("node:fs").readFileSync(path, "utf8");
  const at = new URL(f.fields.address);
  const req = https.request(
    { host: "127.0.0.1", port: at.port, path: "/signin", method: "POST", servername: at.hostname, ca,
      headers: { host: at.host, origin: at.origin, "content-type": "application/x-www-form-urlencoded" },
      agent: false },
    (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => {
        const cookie = String(res.headers["set-cookie"] || "").split(";")[0];
        const header = (/name="pompom-header" content="([^"]+)"/.exec(body) || [])[1];
        appendFileSync(log, "redeemed " + res.statusCode + " " + cookie + " " + header + "\\n");
        if (mode === "signin-ends") frame({ v: 1, id: f.id, ok: false, fields: { reason: "page-ended" } });
        if (mode === "signin-tab") frame({ v: 1, id: f.id, ok: true, fields: {} });
      });
    },
  );
  req.on("error", (e) => appendFileSync(log, "redeem error " + e.message + "\\n"));
  req.end("code=" + f.fields.code);
}
frame({ pompom: "hello", v: mode === "old" ? 1 : 2, side: "window", retire: false });
frame({ v: 1, ev: "ready", fields: readyFields() });
if (mode === "exit") setTimeout(() => process.exit(3), 30);
appendFileSync(log, "started " + process.pid + "\\n");
if (mode === "received") frame({ v: 1, ev: "received", fields: { ownAct: true, paths: [path] } });
if (mode === "unmarked") frame({ v: 1, ev: "received", fields: { ownAct: false, paths: [path] } });
if (mode === "mute") setTimeout(() => process.stdout.end(), 50);
// "stage": ask 1 says where its file lies (<log>.src, outside the vault, the same bytes), for core
// to judge its place; ask 2 says nothing, so it would count private.
if (mode === "stage") {
  const fs = require("node:fs");
  fs.writeFileSync(log + ".src", "hello from the Dock");
  const st = fs.statSync(log + ".src", { bigint: true });
  // Its place is told only where its numbers fit a frame, as a Mac's do: a Windows file's id is
  // often past 2^53, and a frame out of range closes the channel (the Dock app is on a Mac only).
  const most = BigInt(Number.MAX_SAFE_INTEGER);
  const safe = st.dev <= most && st.ino <= most;
  const place = safe ? { path: fs.realpathSync(log + ".src"), held: fs.realpathSync(log + ".src"), dev: Number(st.dev), ino: Number(st.ino) } : {};
  appendFileSync(log, "place-told " + safe + "\\n");
  frame({ v: 1, ev: "stage-ask", fields: { ask: 1, size: 19, name: "a.txt", ...place } });
  frame({ v: 1, ev: "stage-ask", fields: { ask: 2, size: 19, name: "a.txt" } });
}
if (mode === "stage-kinds")
  for (const [ask, size, name] of [[1, 19, "Note.md"], [2, 4, "x.bin"], [3, 19, "List.txt"]])
    frame({ v: 1, ev: "stage-ask", fields: { ask, size, name } });
// "stage-later": the text file of "stage-kinds" (ask 3, then its repeat), once <log>.go is there;
// another text file (ask 5, "Other.txt") once <log>.go2 is there.
if (mode === "stage-later") {
  const go = setInterval(() => {
    if (!require("node:fs").existsSync(log + ".go")) return;
    clearInterval(go);
    frame({ v: 1, ev: "stage-ask", fields: { ask: 3, size: 19, name: "List.txt" } });
  }, 50);
  const go2 = setInterval(() => {
    if (!require("node:fs").existsSync(log + ".go2")) return;
    clearInterval(go2);
    frame({ v: 1, ev: "stage-ask", fields: { ask: 5, size: 19, name: "Other.txt" } });
  }, 50);
}
if (mode === "staging-held") {
  frame({ v: 1, ev: "stage-ask", fields: { ask: 1, size: 3, name: "a.txt" } });
  frame({ v: 1, ev: "staged", fields: { id: "0".repeat(32), length: 3, sha256: "a".repeat(64) } });
}
if (mode.startsWith("titles")) {
  const fs = require("node:fs");
  const look = setInterval(() => {
    if (!fs.existsSync(log + ".titles")) return;
    const titles = readSignal(log + ".titles");
    if (titles === null) return;
    clearInterval(look);
    for (const [window, path] of titles)
      frame({ v: 1, ev: "title-for", fields: { window, path } });
  }, 20);
  let asks = 0;
  const links = setInterval(() => {
    if (!fs.existsSync(log + ".links")) return;
    const asked = readSignal(log + ".links");
    if (asked === null) return;
    fs.rmSync(log + ".links");
    for (const [window, url] of asked) frame({ v: 1, ev: "link-asked", fields: { window, url, ask: ++asks } });
  }, 20);
  links.unref();
}
if (mode === "signin-tab") {
  const fs = require("node:fs");
  setInterval(() => {
    // <log>.asked-then-out: Sign in pressed, then a late report from another window, at once.
    if (fs.existsSync(log + ".asked-then-out")) {
      fs.rmSync(log + ".asked-then-out");
      frame({ v: 1, ev: "sign-in-asked", fields: {} });
      frame({ v: 1, ev: "signed-out", fields: { window: 2 } });
    }
    // <log>.received (JSON paths): an open of them, the user's own act; <log>.drop (JSON
    // fields): one drop's captures answered (4.4). Each sent once, the file removed.
    const said = fs.existsSync(log + ".received") ? readSignal(log + ".received") : null;
    if (said !== null) {
      fs.rmSync(log + ".received");
      appendFileSync(log, "sent received " + JSON.stringify(said) + "\\n");
      // Paths: one open of them; objects: each sent as an open's fields, the own act by default.
      if (said.every((x) => typeof x === "string"))
        frame({ v: 1, ev: "received", fields: { ownAct: true, paths: said } });
      else for (const f of said) frame({ v: 1, ev: "received", fields: { ownAct: true, ...f } });
    }
    const fields = fs.existsSync(log + ".drop") ? readSignal(log + ".drop") : null;
    if (fields !== null) {
      fs.rmSync(log + ".drop");
      appendFileSync(log, "sent dropped " + JSON.stringify(fields) + "\\n");
      frame({ v: 1, ev: "dropped", fields });
    }
    for (const [file, ev] of [[log + ".signed-out", "signed-out"], [log + ".asked", "sign-in-asked"]]) {
      if (!fs.existsSync(file)) continue;
      // A number in the file: that many at once, as every window says so when the cookie goes.
      const times = Number(fs.readFileSync(file, "utf8").trim() || "1");
      fs.rmSync(file);
      for (let i = 0; i < times; i++)
        frame({ v: 1, ev, fields: ev === "signed-out" ? { window: 1 + i } : {} });
    }
  }, 20);
}
if (mode === "flood")
  for (let i = 0; i < 200; i++)
    frame({ v: 1, ev: "received", fields: { ownAct: false, paths: ["/flood.md"] } });
if (mode === "received-quit") frame({ v: 1, ev: "received", fields: { ownAct: false, paths: ["/a.md"] } });
if (mode === "quit" || mode === "received-quit") {
  const body = Buffer.from(JSON.stringify({ v: 1, ev: "quit-asked", fields: {} }));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  process.stdout.write(Buffer.concat([head, body]), () => process.exit(0));
}
setInterval(() => {}, 1000);
`;
