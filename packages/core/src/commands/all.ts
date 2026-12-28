import { featuresAtStart, type Piece } from "../features.ts";
import { ALIAS_COMMANDS } from "./alias-commands.ts";
import { ASK_COMMANDS } from "./ask-commands.ts";
import { AT_HAND_COMMANDS } from "./at-hand-commands.ts";
import { BACKUP_COMMANDS } from "./backup-commands.ts";
import { CAPTURE_COMMANDS } from "./capture-commands.ts";
import { CAPTURE_FOLDER_COMMANDS } from "./capture-folder-commands.ts";
import { CLIENT_COMMANDS } from "./client-commands.ts";
import { CLIP_COMMANDS } from "./clip-commands.ts";
import { CODE_COMMANDS } from "./code-commands.ts";
import { completion } from "./completion-command.ts";
import { APP_COMMANDS } from "./connect-app-commands.ts";
import { CONTEXT_COMMANDS } from "./context-commands.ts";
import {
  defaultAppRestore,
  defaultAppSet,
  defaultAppStatusCommand,
} from "./default-app-commands.ts";
import { DOCTOR_COMMANDS } from "./doctor-command.ts";
import { EMOJI_COMMANDS } from "./emoji-commands.ts";
import { EXAMPLES_COMMANDS } from "./examples-commands.ts";
import { FACT_COMMANDS } from "./fact-commands.ts";
import { FEATURES_COMMANDS } from "./features-commands.ts";
import { FILE_COMMANDS } from "./file-commands.ts";
import { FILES_COMMANDS } from "./files-commands.ts";
import { FILING_COMMANDS } from "./filing-commands.ts";
import { FIND_COMMANDS } from "./find-commands.ts";
import { FOLDER_COMMANDS } from "./folder-commands.ts";
import { FOLDER_ICON_COMMANDS } from "./folder-icon-commands.ts";
import { GRANT_COMMANDS } from "./grant-commands.ts";
import { GRAPH_ASK_COMMANDS } from "./graph-ask-commands.ts";
import { graph } from "./graph-command.ts";
import { GRAPH_MAP_COMMANDS } from "./graph-map-commands.ts";
import { GRAPH_PAST_COMMANDS } from "./graph-past-commands.ts";
import { graphPrint } from "./graph-print-command.ts";
import { GRAPH_VIEW_COMMANDS } from "./graph-views-commands.ts";
import { GUIDE_COMMANDS } from "./guide-commands.ts";
import { GUIDELINES_COMMANDS } from "./guidelines-commands.ts";
import { HANDOVER_COMMANDS } from "./handover-commands.ts";
import { HISTORY_COMMANDS } from "./history-commands.ts";
import { httpsRemove } from "./https-remove-command.ts";
import { httpsOffer, httpsSetup } from "./https-setup-command.ts";
import { ICON_COMMANDS } from "./icon-commands.ts";
import { index } from "./index-command.ts";
import { init } from "./init.ts";
import { LINK_TITLE_COMMANDS } from "./link-title-commands.ts";
import { linkMention, linkReaches, links } from "./links-command.ts";
import { localNameCmd } from "./local-name-command.ts";
import { margin, marginPutBack, marginPutBackProperties } from "./margin-command.ts";
import { mcp } from "./mcp-command.ts";
import { MEANING_COMMANDS } from "./meaning-commands.ts";
import { MIGRATE_COMMANDS } from "./migrate-commands.ts";
import { NAMES_COMMANDS } from "./names-command.ts";
import { settingsNeeds } from "./needs-command.ts";
import { NOTE_FILES_COMMANDS } from "./note-files-command.ts";
import { notes } from "./notes-command.ts";
import { NOTIFIER_COMMANDS } from "./notifier-commands.ts";
import { open } from "./open-command.ts";
import { openedChoose } from "./opened-choose-command.ts";
import { OPENED_COMMANDS } from "./opened-commands.ts";
import { openedAllowFolders, openedFind } from "./opened-find-command.ts";
import { PDF_COMMANDS } from "./pdf-commands.ts";
import { pictureCommands } from "./picture-commands.ts";
import { PROVIDER_COMMANDS } from "./provider-commands.ts";
import type { Command } from "./registry.ts";
import { RELATED_COMMANDS } from "./related-commands.ts";
import { REMINDER_COMMANDS } from "./reminder-commands.ts";
import { render } from "./render-command.ts";
import { SCREEN_COMMANDS } from "./screen-commands.ts";
import { search } from "./search-command.ts";
import { serve } from "./serve-command.ts";
import { SERVICE_COMMANDS } from "./service-commands.ts";
import { show } from "./show-command.ts";
import { SPELL_COMMANDS } from "./spell-commands.ts";
import { TABLE_COMMANDS } from "./table-commands.ts";
import { TABLE_READ_COMMANDS } from "./table-read-commands.ts";
import { TASK_COMMANDS } from "./task-commands.ts";
import { TRASH_COMMANDS } from "./trash-commands.ts";
import { UPDATE_COMMANDS } from "./update-commands.ts";
import { repeatRead, whenRead } from "./when-command.ts";

/** Every command, in the order help lists them. The CLI, HTTP routes and MCP tools come from this list. */
export const COMMANDS: Command[] = [
  init,
  index,
  search,
  ...MEANING_COMMANDS,
  notes,
  links,
  linkMention,
  linkReaches,
  ...RELATED_COMMANDS,
  margin,
  marginPutBack,
  marginPutBackProperties,
  graph,
  ...GRAPH_MAP_COMMANDS,
  graphPrint,
  ...GRAPH_ASK_COMMANDS,
  ...GRAPH_PAST_COMMANDS,
  ...GRAPH_VIEW_COMMANDS,
  render,
  ...FILE_COMMANDS,
  ...NOTE_FILES_COMMANDS,
  settingsNeeds,
  ...FILES_COMMANDS,
  ...EXAMPLES_COMMANDS,
  ...FOLDER_COMMANDS,
  ...TRASH_COMMANDS,
  ...NAMES_COMMANDS,
  ...HISTORY_COMMANDS,
  ...BACKUP_COMMANDS,
  ...GRANT_COMMANDS,
  ...PROVIDER_COMMANDS,
  ...ASK_COMMANDS,
  ...CONTEXT_COMMANDS,
  ...HANDOVER_COMMANDS,
  ...CLIENT_COMMANDS,
  ...APP_COMMANDS,
  // Terminal advice here leaves the MCP implementation to agent-guide step 2.
  { ...mcp, forAgents: "use" },
  ...TASK_COMMANDS,
  ...SPELL_COMMANDS,
  ...AT_HAND_COMMANDS,
  ...FACT_COMMANDS,
  ...CLIP_COMMANDS,
  ...LINK_TITLE_COMMANDS,
  ...EMOJI_COMMANDS,
  ...CAPTURE_COMMANDS,
  ...SCREEN_COMMANDS,
  ...CAPTURE_FOLDER_COMMANDS,
  ...PDF_COMMANDS,
  ...pictureCommands,
  // Night filing: each command belongs to its piece (`feature`), offered only while it is on.
  ...FILING_COMMANDS,
  ...REMINDER_COMMANDS,
  ...NOTIFIER_COMMANDS,
  ...ALIAS_COMMANDS,
  ...FIND_COMMANDS,
  ...ICON_COMMANDS,
  ...TABLE_COMMANDS,
  ...TABLE_READ_COMMANDS,
  ...FOLDER_ICON_COMMANDS,
  ...CODE_COMMANDS,
  whenRead,
  repeatRead,
  serve,
  ...SERVICE_COMMANDS,
  ...UPDATE_COMMANDS,
  httpsRemove,
  localNameCmd,
  httpsOffer,
  httpsSetup,
  ...DOCTOR_COMMANDS,
  ...MIGRATE_COMMANDS,
  open,
  show,
  openedChoose,
  openedFind,
  openedAllowFolders,
  defaultAppStatusCommand,
  defaultAppSet,
  defaultAppRestore,
  ...OPENED_COMMANDS,
  ...FEATURES_COMMANDS,
  completion,
  ...GUIDE_COMMANDS,
  ...GUIDELINES_COMMANDS,
] as unknown as Command[];

/**
 * The commands this process offers: every command but those of a piece that is off (features.ts),
 * as the pieces were when it started. Every shell takes its list from here (rule 3).
 */
export function commandsOn(on: Record<Piece, boolean> = featuresAtStart()): Command[] {
  return onlyOn(COMMANDS, on);
}

/** The commands of a list whose piece, if they belong to one, is on. */
export const onlyOn = (list: Command[], on: Record<Piece, boolean>) =>
  list.filter((c) => !c.feature || on[c.feature]);
