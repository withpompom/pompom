// The hero and Command Bar illustrations. Only the examples on the page are used.
(() => {
  const section = document.getElementById("command-bar");
  if (!section) return;
  const demo = section.querySelector(".cb-page");
  const steps = [...section.querySelectorAll(".cb-steps button")];
  const picker = section.querySelector(".cb-stories");
  const choices = [...picker.querySelectorAll("button")];
  const examples = choices.map((button) => {
    const page = document.getElementById(button.getAttribute("aria-controls"));
    const scenes = [...page.querySelectorAll("[data-scene]")];
    const query = page.querySelector(".cb-query");
    const proposal = page.querySelector(".cb-proposal");
    return {
      page, scenes, query, proposal,
      words: [query.textContent, ...scenes.slice(1).map((scene) => scene.getAttribute("aria-label"))],
      hits: page.querySelectorAll(".cb-hit"),
      add: proposal.querySelector("button"),
      saved: page.querySelector(".cb-saved"),
    };
  });
  const project = document.getElementById("lab-project");
  const citation = demo.querySelector('[data-source="project"]');
  const hero = document.getElementById("hero-illustration");
  const heroPicker = document.querySelector(".hero-stories");
  const heroChoices = [...heroPicker.querySelectorAll("button")];
  const labels = [hero.getAttribute("aria-label"), hero.dataset.researchLabel];
  // Capture the original references once, including those inside the shared task row.
  const parts = [];
  hero.querySelectorAll("[data-replaces]").forEach((replacement) => {
    const id = replacement.dataset.replaces;
    if (replacement.localName === "path") {
      const path = document.getElementById(id);
      parts.push([path, "d", path.getAttribute("d"), replacement.getAttribute("d")]);
    } else {
      hero.querySelectorAll(`use[href="#${id}"]`).forEach((use) => {
        parts.push([use, "href", `#${id}`, `#${replacement.id}`]);
      });
    }
  });
  let active;
  const play = section.querySelector(".cb-play");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  let index = 0;
  let playing = !calm.matches;
  let inView = false;
  let timer;

  function motion() {
    play.textContent = playing ? "Pause" : "Play";
    play.toggleAttribute("data-paused", !playing);
    play.setAttribute("aria-label", play.textContent + " the Command Bar demonstration");
  }

  function show(next, type = false) {
    clearTimeout(timer);
    const { words, scenes, query, hits, proposal, add, saved } = active;
    index = next;
    const text = words[index];
    const scene = scenes[index];
    steps.forEach((step, i) => step.setAttribute("aria-pressed", String(i === index)));
    scenes.forEach((el) => {
      if (el !== scene || type) el.setAttribute("aria-hidden", "true");
    });
    hits.forEach((hit) => hit.classList.remove("cb-selected"));
    project.hidden = true;
    citation.setAttribute("aria-expanded", "false");
    proposal.hidden = false;
    add.classList.remove("pressing");
    saved.hidden = true;

    let count = type && !calm.matches ? 0 : text.length;
    function write() {
      query.textContent = text.slice(0, count);
      if (count < text.length) {
        count++;
        timer = setTimeout(write, 43);
        return;
      }
      scene.removeAttribute("aria-hidden");
      if (!playing || !inView) return;
      if (scene.dataset.scene === "act") {
        timer = setTimeout(() => {
          add.classList.add("pressing");
          timer = setTimeout(showTask, 450);
        }, 2450);
      } else {
        // Both passages and the cited answer need time to read after typing finishes.
        timer = setTimeout(() => show(index + 1, true), scene.dataset.scene === "find" ? 7200 : 6500);
      }
    }
    write();
  }

  function showTask() {
    const { proposal, saved } = active;
    proposal.hidden = true;
    saved.hidden = false;
    if (playing && inView) timer = setTimeout(() => show(0, true), 3450);
  }

  function pause() {
    playing = false;
    clearTimeout(timer);
    motion();
    // Complete a word in progress, so a paused example always makes sense.
    active.add.classList.remove("pressing");
    if (active.scenes[index].hasAttribute("aria-hidden")) show(index);
  }

  const playground = document.getElementById("playground");
  playground?.addEventListener("playground-choice", ({ detail }) => {
    if (examples[detail] && active !== examples[detail]) choose(detail);
  });
  function choose(i) {
    active = examples[i];
    hero.setAttribute("aria-label", labels[i]);
    for (const [part, attr, daily, lab] of parts) part.setAttribute(attr, i === 0 ? daily : lab);
    choices.forEach((button, n) => {
      button.setAttribute("aria-pressed", String(n === i));
      heroChoices[n].setAttribute("aria-pressed", String(n === i));
      examples[n].page.hidden = n !== i;
    });
    steps.forEach((step, n) => step.setAttribute("aria-controls", active.scenes[n].id));
    show(index);
    if (playground) playground.dispatchEvent(new document.defaultView.CustomEvent("home-choice", { detail: i }));
  }
  heroChoices.forEach((button, i) => button.addEventListener("click", () => choose(i)));
  choices.forEach((button, i) => button.addEventListener("click", () => {
    pause();
    choose(i);
  }));
  steps.forEach((step, i) => {
    step.disabled = false;
    step.addEventListener("click", () => {
      pause();
      show(i);
    });
  });
  demo.addEventListener("focusin", pause);
  demo.querySelectorAll("[data-source]").forEach((source) => {
    source.addEventListener("click", () => {
      pause();
      if (source === citation) {
        project.hidden = !project.hidden;
        citation.setAttribute("aria-expanded", String(!project.hidden));
        if (!project.hidden) project.focus();
        return;
      }
      const chosen = active.hits[Number(source.dataset.source)];
      steps[0].focus({ preventScroll: true });
      show(0);
      chosen.classList.add("cb-selected");
      chosen.focus({ preventScroll: true });
    });
  });
  examples.forEach(({ add, saved }) => {
    add.addEventListener("click", () => {
      pause();
      showTask();
      saved.focus({ preventScroll: true });
    });
  });
  play.addEventListener("click", () => {
    if (playing) pause();
    else {
      playing = true;
      motion();
      show(index, true);
    }
  });
  calm.addEventListener("change", () => {
    if (calm.matches) pause();
  });
  play.hidden = false;
  picker.hidden = false;
  heroPicker.hidden = false;
  motion();
  choose(window.location.hash === "#research" ? 1 : 0);
  window.addEventListener("hashchange", () => {
    // Back and Forward restore a saved notebook before hashchange fires.
    // Only a fresh chapter link should choose a notebook from its fragment.
    if (window.history?.state?.pg) return;
    const hash = window.location.hash;
    if (hash === "#research" || hash === "#command-bar") choose(hash === "#research" ? 1 : 0);
  });
  function visible(onScreen) {
    if (onScreen === inView) return;
    inView = onScreen;
    if (playing) show(index, inView);
  }
  let seen = false;
  new IntersectionObserver(([entry]) => {
    seen = entry.intersectionRatio >= 0.3;
    visible(seen && !document.hidden);
  }, { threshold: 0.3 }).observe(demo);
  document.addEventListener("visibilitychange", () => visible(seen && !document.hidden));
})();
