// As on the preview page, only copy a known line when the reader sees that exact line.
const commands = {
  mac: "curl --proto '=https' --tlsv1.2 -fsSL https://withpompom.com/install.sh | sh -s -- --uninstall",
  brew: "brew uninstall pompom",
  windows: "& ([scriptblock]::Create((irm https://withpompom.com/install.ps1))) -Uninstall",
};

for (const button of document.querySelectorAll("button[data-copy]")) {
  const id = button.dataset.copy;
  const line = document.getElementById(id);
  if (!line || !Object.hasOwn(commands, id)) continue;
  const command = commands[id];
  let timer;
  button.addEventListener("click", async () => {
    clearTimeout(timer);
    if (line.innerText !== command) {
      button.textContent = "Check line";
    } else {
      try {
        await navigator.clipboard.writeText(command);
        button.textContent = "Copied";
      } catch {
        getSelection().selectAllChildren(line);
        button.textContent = "Selected";
      }
    }
    timer = setTimeout(() => {
      button.textContent = "Copy";
    }, 2000);
  });
  button.hidden = false;
}
