// Light or dark. The choice is a vault setting (theme in pompom.yaml), like any other; this browser
// keeps a copy only so the first paint is already the right colour.
import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { Moon, Sun } from "./icons.tsx";

export type Theme = "system" | "light" | "dark";
const COPY = "pompom.theme";
const THEMES: readonly string[] = ["system", "light", "dark"];
const valid = (t: unknown): t is Theme => typeof t === "string" && THEMES.includes(t);

const dark = () => window.matchMedia("(prefers-color-scheme: dark)");
/** The theme on screen now, whatever set it. */
const onScreen = (): "light" | "dark" => {
  const t = document.documentElement.dataset.theme;
  return t === "dark" || t === "light" ? t : dark().matches ? "dark" : "light";
};

let chosen: Theme = "system";
/** The theme setting as this page last read or chose it: Follow the computer, Light or Dark. */
export const themeChosen = (): Theme => chosen;

/** A choice being saved: until the save is answered, reading the setting does not undo it. */
let saving: Promise<unknown> | undefined;

/** Choose a theme: on the page at once, then saved to the vault's settings. */
export function chooseTheme(t: Theme): Promise<unknown> {
  applyTheme(t);
  const save = call("settings set", { name: "theme", value: t }).catch(() => {});
  saving = save;
  void save.then(() => {
    if (saving === save) saving = undefined;
  });
  return save;
}

/** The theme a quick switch gives: the other of light and dark from what shows now. */
export const otherTheme = (): "light" | "dark" => (onScreen() === "dark" ? "light" : "dark");

/** Put a theme on the page. "system" leaves it to the Mac. */
export function applyTheme(t: Theme) {
  chosen = t;
  const root = document.documentElement;
  if (t === "system") delete root.dataset.theme;
  else root.dataset.theme = t;
  try {
    localStorage.setItem(COPY, t);
  } catch {}
  window.dispatchEvent(new Event("pompom-theme"));
}

/** Before the first paint: the copy from last time, if any. */
export function applyThemeCopy() {
  try {
    const t = localStorage.getItem(COPY);
    if (t === "light" || t === "dark") {
      document.documentElement.dataset.theme = t;
      chosen = t;
    } else delete document.documentElement.dataset.theme;
  } catch {}
}

/** The colour a token has in the theme on screen, for drawings that cannot use CSS. */
export const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function ThemeToggle({ version }: { version: number }) {
  const [, redraw] = useState(0);

  // The setting, read again whenever the vault changes (an edit to pompom.yaml by hand included).
  // A server that does not know the setting, or a value that makes no sense, changes nothing.
  useEffect(() => {
    void version;
    let live = true;
    const read = () =>
      call<{ settings: { theme?: unknown } }>("settings show", {}).then(
        (r) => {
          if (!live || saving || !valid(r.settings.theme)) return;
          applyTheme(r.settings.theme);
          redraw((n) => n + 1);
        },
        () => {},
      );
    void (saving ? saving.then(read) : read());
    return () => {
      live = false;
    };
  }, [version]);

  // Following the Mac: its switch changes the icon too. A choice made in Settings redraws it.
  useEffect(() => {
    const m = dark();
    const on = () => {
      window.dispatchEvent(new Event("pompom-theme"));
      redraw((n) => n + 1);
    };
    const chose = () => redraw((n) => n + 1);
    m.addEventListener("change", on);
    window.addEventListener("pompom-theme", chose);
    return () => {
      m.removeEventListener("change", on);
      window.removeEventListener("pompom-theme", chose);
    };
  }, []);

  const next = onScreen() === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      aria-label={next === "dark" ? "Dark mode" : "Light mode"}
      title={next === "dark" ? "Switch to dark mode" : "Switch to light mode"}
      onClick={() => {
        void chooseTheme(next);
        redraw((n) => n + 1);
      }}
    >
      {next === "dark" ? <Moon /> : <Sun />}
    </button>
  );
}
