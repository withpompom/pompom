// The phone's menu closes when a chapter is chosen, on Escape, or on a tap elsewhere.
const menu = document.querySelector(".menu");
if (menu) {
  for (const a of menu.querySelectorAll("a")) a.addEventListener("click", () => menu.removeAttribute("open"));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.open) {
      menu.removeAttribute("open");
      menu.querySelector("summary").focus();
    }
  });
  document.addEventListener("click", (e) => {
    if (menu.open && !menu.contains(e.target)) menu.removeAttribute("open");
  });
}

// The hamster in the bar takes the mood of the chapter being read, and its own face again outside the five.
const face = document.querySelector(".nav .brand img");
const chapters = [
  ["memory", "writing"], ["learn", "studying"], ["connect", "exploring"], ["think", "curious"], ["ai", "tinkering"],
].map(([id, mood]) => [document.getElementById(id), `/moods/${mood}.svg`]).filter(([el]) => el);
if (face && chapters.length) {
  const home = face.getAttribute("src");
  const holder = face.parentElement;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  let shown = home, wanted = home, timer = 0, queued = false;
  const pick = () => {
    // A chapter runs from its top to the next chapter's top; the last ends with its own section.
    const line = innerHeight * 0.4;
    let src = home;
    chapters.forEach(([el, mood], i) => {
      const top = el.getBoundingClientRect().top;
      const end = i + 1 < chapters.length ? chapters[i + 1][0].getBoundingClientRect().top : el.getBoundingClientRect().bottom;
      if (top <= line && end > line) src = mood;
    });
    return src;
  };
  // The mood changes at once with a small hop, as in the app.
  const show = (src) => {
    if (src === shown) return;
    shown = src;
    const pic = new Image();
    pic.src = src;
    const go = () => {
      if (shown !== src) return;
      face.src = src;
      face.classList.toggle("mood-on", src !== home);
      if (calm.matches) return;
      holder.classList.remove("hop");
      void holder.offsetWidth;
      holder.classList.add("hop");
    };
    pic.decode().then(go, go);
  };
  // Wait until the reader settles in a chapter, so scrolling past several never flickers.
  const update = () => {
    queued = false;
    const src = pick();
    if (src === wanted) return;
    wanted = src;
    clearTimeout(timer);
    timer = setTimeout(() => show(wanted), 250);
  };
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  addEventListener("scroll", ask, { passive: true });
  addEventListener("resize", ask);
  const first = pick();
  wanted = first;
  show(first);
}
