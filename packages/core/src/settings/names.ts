// Names only, so the page can import waiting.ts without the vault's Node dependencies.
// The complete Record is checked against the settings schema: adding or removing a setting
// makes TypeScript require the same change here. No name supplied by a note can enter this list.
import type { SettingName } from "../vault/settings.ts";

const names: Record<SettingName, true> = {
  version: true,
  id: true,
  private_tags: true,
  theme: true,
  ask_model: true,
  notifications: true,
  dim_the_rest: true,
  spelling: true,
  fix_typos: true,
  complete_words: true,
  complete_phrases: true,
  complete_pinyin: true,
  english: true,
  emoji_skin_tone: true,
  screenshots_to_cloud: true,
  captures_copy: true,
  at_hand_remember: true,
  pins: true,
  not_private: true,
  graph: true,
  migrations: true,
  quiet_hours: true,
  morning_notice: true,
};
export const SETTING_NAMES: readonly string[] = Object.keys(names);
