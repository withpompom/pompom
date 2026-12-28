// The install page: each Copy button copies the line it names, and says so for a moment.
// What is copied is written here, never read from the page, as on the friends' page (copy.js).
// When the line shown is not exactly the one here, nothing is copied.
const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const link = "https://withpompom.com";

// The same install lines as the README's; removing takes an option.
const fetched = `curl --proto '=https' --tlsv1.2 -fsSL ${link}/install.sh | sh`;
const sh = (flag) => `${fetched} -s -- ${flag}`;
const ps = (flag) => `& ([scriptblock]::Create((irm ${link}/install.ps1))) ${flag}`;
const LINES = {
  "install-line-mac": () => fetched,
  "remove-line-mac": () => sh("--uninstall"),
  "install-line-linux": () => fetched,
  "remove-line-linux": () => sh("--uninstall"),
  "install-line-win": () => `irm ${link}/install.ps1 | iex`,
  "remove-line-win": () => ps("-Uninstall"),
  "brew-line": () => "brew install withpompom/tap/pompom",
  "brew-init-line": () => "pompom init",
  "brew-stop-line": () => "pompom stop",
  "brew-remove-line": () => "brew uninstall pompom",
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
      button.textContent = /Mac/.test(navigator.userAgent) ? "Press ⌘C" : "Press Ctrl C";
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
