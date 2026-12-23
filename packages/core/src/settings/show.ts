// `pompom settings show <words>` (docs/settings-plan.md, section 7): the rows matching the words,
// each with its value where the command can give one and the terminal's command to change it. It
// reads the catalogue and the vault's settings, never your dictionary: a command's answer can leave
// the page.
import type { Piece } from "../features.ts";
import type { Settings } from "../vault/settings.ts";
import { CATALOGUE, GROUPS, present, type SettingEntry, settingById } from "./catalogue.ts";
import { searchSettings } from "./match.ts";

export interface ShownRow {
  id: string;
  title: string;
  /** "Group · Section". */
  where: string;
  value?: string;
  /** The terminal's command, or "change it in Settings" with the row's address; none for a fact. */
  change?: string;
  /** Where the page shows it. */
  address: string;
}

/** The value the command can give for a row: the vault's settings and the update switch. */
export function settingValue(
  id: string,
  settings: Settings,
  updates: boolean | undefined,
): string | undefined {
  switch (id) {
    case "theme":
      return settings.theme === "system" ? "follow the computer" : settings.theme;
    case "dim-the-rest":
      return settings.dim_the_rest;
    case "check-spelling":
      return settings.spelling;
    case "fix-typos":
      return settings.fix_typos;
    case "complete-words":
      return settings.complete_words;
    case "complete-phrases":
      return settings.complete_phrases;
    case "complete-pinyin":
      return settings.complete_pinyin;
    case "english":
      return settings.english;
    case "at-hand-remember":
      return settings.at_hand_remember;
    case "screenshots-to-cloud":
      return settings.screenshots_to_cloud;
    case "captures-copy":
      return settings.captures_copy;
    case "answer-model":
      return settings.ask_model;
    case "notifications-switch":
      return settings.notifications;
    case "morning-notice":
      return settings.morning_notice;
    case "private-tag-list":
      return settings.private_tags.map((t) => `#${t.replace(/^#/, "")}`).join(", ") || "none";
    case "keep-updated":
      return updates === undefined ? undefined : updates ? "on" : "off";
    default:
      return undefined;
  }
}

/** A setting's address, from Pompom's own address (`http://pompom.localhost:4747`, or this person's). */
export const addressOf = (base: string, id: string) => `${base}/#/settings/${id}`;

const whereOf = (e: SettingEntry) => {
  const group = GROUPS.find((g) => g.id === e.group)?.title ?? "";
  const section = e.section ? settingById(e.section)?.title : undefined;
  return section ? `${group} · ${section}` : group;
};

/** Problems in pompom.yaml, as the terminal without the grant hears them (they can quote the file). */
export const PROBLEM_HIDDEN = "Something in pompom.yaml needs a look; Pompom's settings show what.";

/** What the terminal is told of the private tags without the Private grant. */
export const TAGS_HIDDEN =
  "hidden from the terminal (let it see Private notes in Pompom's settings to show them)";

export function showMatching(
  words: string,
  here: {
    settings: Settings;
    updates: boolean | undefined;
    pieces: Partial<Record<Piece, boolean>>;
    mac: boolean;
    ownInstall: boolean;
    /** The terminal without the Private grant: private tags' names are neither matched nor shown. */
    tagsHidden?: boolean;
    /** Pompom's address for this person, as the running server or the recorded port gives it. */
    base: string;
  },
): ShownRow[] {
  const shownValue = (id: string) =>
    here.tagsHidden && id === "private-tag-list"
      ? TAGS_HIDDEN
      : settingValue(id, here.settings, here.updates);
  const extra: Record<string, { values: string[] }> = {};
  for (const e of CATALOGUE) {
    if (here.tagsHidden && e.id === "private-tag-list") continue;
    const v = settingValue(e.id, here.settings, here.updates);
    if (v !== undefined) extra[e.id] = { values: [v] };
  }
  const found = searchSettings(words, { present: (e) => present(e, here), extra });
  return found.rows.flatMap(({ id }) => {
    const e = settingById(id);
    if (!e) return [];
    const value = shownValue(id);
    return [
      {
        id,
        title: e.title,
        where: whereOf(e),
        ...(value !== undefined ? { value } : {}),
        ...(e.change === "here"
          ? { change: `change it in Settings: ${addressOf(here.base, id)}` }
          : e.change
            ? { change: e.change }
            : {}),
        address: addressOf(here.base, id),
      },
    ];
  });
}
