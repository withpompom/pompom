// The friends' page: each Copy button copies the line it names, and says so for a moment.
// What is copied is built here, from this page's own address, never read from the page: a line
// changed in the bucket could hide a second command in a span nobody sees, which a copy of the
// line's text would carry into the terminal (security review area 6, card S6, 27 November 2026).
// When the line shown is not exactly the one built, nothing is copied.
const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// The friends' link this page is served at: https://withpompom.com/preview/<code>.
const link = (() => {
  const code = /^\/preview\/([0-9a-f]{32})(\/|\/index\.html)?$/.exec(location.pathname)?.[1];
  return location.protocol === "https:" && code ? `${location.origin}/preview/${code}` : "";
})();

const sh = (flag) => `curl --proto '=https' --tlsv1.2 -fsSL ${link}/install.sh | sh -s -- ${flag}`;
const ps = (flag) => `& ([scriptblock]::Create((irm ${link}/install.ps1))) ${flag}`;
const LINES = {
  "install-line-mac": () => link && sh("--init"),
  "remove-line-mac": () => link && sh("--uninstall"),
  "install-line-linux": () => link && sh("--init"),
  "remove-line-linux": () => link && sh("--uninstall"),
  "install-line-win": () => link && ps("-Init"),
  "remove-line-win": () => link && ps("-Uninstall"),
  "git-line": () => "winget install --id Git.Git -e --source winget",
};

const copy = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Without the clipboard (an older browser, say), the line is selected for ⌘C instead.
    return false;
  }
};

for (const button of document.querySelectorAll("button[data-copy]")) {
  const id = button.dataset.copy;
  const line = document.getElementById(id);
  if (!line || !Object.prototype.hasOwnProperty.call(LINES, id)) continue;
  let timer = 0;
  button.addEventListener("click", async () => {
    const text = LINES[id]();
    clearTimeout(timer);
    // The line as shown (innerText leaves out what is hidden) must be exactly the one built.
    if (!text || line.innerText.trim() !== text) {
      button.textContent = "Type it by hand";
    } else if (await copy(text)) {
      button.innerHTML = `${TICK}Copied`;
      button.classList.add("done");
    } else {
      getSelection().selectAllChildren(line);
      button.textContent = "Press ⌘C";
    }
    timer = setTimeout(() => {
      button.textContent = "Copy";
      button.classList.remove("done");
    }, 2000);
  });
}

// The install choice starts on the computer this is read on (without this script it starts on Mac).
{
  const ua = navigator.userAgent;
  const os = /Windows/.test(ua) ? "pick-win" : /Linux|X11/.test(ua) && !/Android/.test(ua) ? "pick-linux" : "pick-mac";
  const radio = document.getElementById(os);
  if (radio) radio.checked = true;
}
