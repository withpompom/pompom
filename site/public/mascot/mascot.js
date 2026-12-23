const motion = matchMedia("(prefers-reduced-motion: reduce)");
const dialog = document.querySelector("dialog");
const formats = dialog.querySelector(".formats");
const preview = dialog.querySelector(".preview");
const picture = preview.querySelector("img");
const statusLine = dialog.querySelector("#status");
const copy = dialog.querySelector("#copy");
let playing = false;

// Both previews use the original frames with soft edges. Keep the GIF for downloads.
function animationURL(links) {
  return links.querySelector('[href$=".gif"]').getAttribute("href").replace(/\.gif$/, ".webp");
}

function play(on) {
  playing = on;
  picture.src = on ? animationURL(formats) : formats.querySelector('[href*="/stickers/"]').href;
  preview.querySelector("span").textContent = on ? "Stop animation" : "Play animation";
}

preview.addEventListener("click", () => play(!playing));
dialog.querySelector(".close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
});
dialog.addEventListener("close", () => picture.removeAttribute("src"));
motion.addEventListener("change", () => {
  if (dialog.open && motion.matches) play(false);
});

for (const button of document.querySelectorAll(".mood button")) {
  const img = button.querySelector("img");
  const still = img.src;
  const links = button.nextElementSibling.content;
  const animation = animationURL(links);
  function stop() {
    if (img.src !== still) img.src = still;
  }
  function start() {
    if (!motion.matches && !dialog.open) img.src = animation;
  }
  button.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") start();
  });
  button.addEventListener("pointerleave", stop);
  button.addEventListener("focus", () => {
    if (button.matches(":focus-visible")) start();
  });
  button.addEventListener("blur", stop);
  motion.addEventListener("change", stop);
  button.addEventListener("click", () => {
    stop();
    formats.replaceChildren(links.cloneNode(true));
    dialog.querySelector("h2").textContent = button.querySelector("span").textContent;
    picture.alt = img.alt;
    statusLine.textContent = "";
    play(!motion.matches);
    dialog.showModal();
  });
}

// Read the original sticker, even while the preview is playing. Images are
// allowed by img-src. The site does not allow network requests with fetch.
async function sticker() {
  const image = new Image();
  image.src = formats.querySelector('[href*="/stickers/"]').href;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 320;
  canvas.getContext("2d").drawImage(image, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No picture"))), "image/png");
  });
}

copy.addEventListener("click", async (event) => {
  if (!event.isTrusted) return;
  const selected = formats.firstElementChild;
  try {
    // Start the write within the press, including on browsers that need
    // user activation before the image has finished decoding.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": sticker() })]);
    if (selected === formats.firstElementChild) statusLine.textContent = "Picture copied.";
  } catch {
    if (selected === formats.firstElementChild)
      statusLine.textContent = "Couldn’t copy here. Choose Sticker to save the picture.";
  }
});
