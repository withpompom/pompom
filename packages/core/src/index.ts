export const VERSION = "0.0.0";
export { DOCK_MENU_PLACES, type DockPlace, dockMenuPlaces } from "./athand/dock-menu.ts";
export { backupFolder, backupsDone, listBackups, makeBackup } from "./backup/backup.ts";
export { CaptureChecker, checkCapture } from "./capture/check.ts";
export {
  DOCK_LINE_REASONS,
  type DockLineReason,
  type DockRefusal,
  dockAdmission,
  dockLineReason,
} from "./capture/dock.ts";
export { carryOut, pendingDue, storeKeptPdfs, withPdfStore } from "./capture/keep.ts";
export { captureKind, kindDatedName } from "./capture/kind-words.ts";
export { housekeep, waitingCount } from "./capture/lifecycle.ts";
export {
  type PdfIndexView,
  type PdfJobProgress,
  pdfJobStep,
  readIntoStore,
  readPdfsAgain,
  readVersionIntoStore,
} from "./capture/pdf/pdf-job.ts";
export { PDF_STORE_FILE, PdfStore } from "./capture/pdf/pdf-store.ts";
export { openQueue, queueRoot } from "./capture/place.ts";
export { capturePicture, capturePictureCopies } from "./capture/preview.ts";
export { readPictureVersionIntoStore } from "./capture/read/picture-job.ts";
export {
  onPictureReaderChange,
  pictureReaderFacts,
  pictureReading,
} from "./capture/read/picture-reader.ts";
export {
  CaptureHelper,
  type CaptureStatus,
  type ScreenRefusal,
  screenSettingName,
} from "./capture/screen/helper.ts";
export { sweepScreenFiles, takeScreenFile } from "./capture/screen/take.ts";
export { journalOf } from "./capture/settle.ts";
export { COMMANDS, commandsOn, onlyOn } from "./commands/all.ts";
export { AUTHOR } from "./commands/author.ts";
export {
  machineDir,
  readMachineConfig,
  readMachineConfigToChange,
  writeMachineConfig,
} from "./commands/config.ts";
export { repointApps } from "./commands/connect-app-commands.ts";
export {
  Context,
  type ContextOptions,
  type DockAppState,
  findVault,
  type ShellPowers,
  VAULT_MARKER,
} from "./commands/context.ts";
export { emptyOldTrash, MAX_ATTACHMENT } from "./commands/file-commands.ts";
export { refreshPast } from "./commands/graph-past-commands.ts";
export { httpsOffer } from "./commands/https-setup-command.ts";
export {
  readNeeds,
  settingsNeeds,
  type WaitingProgram,
  waitingPrograms,
} from "./commands/needs-command.ts";
export { NO_NOTEBOOK, NOT_STARTED } from "./commands/open-command.ts";
export { PDF_SNAPSHOTS } from "./commands/pdf-commands.ts";
export {
  type Attachment,
  type AttachmentSource,
  allows,
  type Client,
  type Command,
  CommandError,
  defineCommand,
  type ErrorCode,
  EXIT_CODES,
  mayAttach,
  PlainError,
  runsInServer,
  type Shell,
} from "./commands/registry.ts";
export { cliOnlyFields, fields, flag } from "./commands/schema.ts";
export { screenKey } from "./commands/screen-commands.ts";
export { DEFAULT_PORT } from "./commands/serve-command.ts";
export {
  askServer,
  commandPath,
  NOT_POMPOM,
  newProofKey,
  overLoopback,
  PROTOCOL,
  proofGuard,
  readWayIn,
  recordedServer,
  runningServers,
  type ServerRecord,
  socketPathFor,
  type WayIn,
  wayInText,
} from "./commands/server-file.ts";
export {
  START_THEN_OPEN,
  STILL_STARTING,
  STOPPED_STARTING,
} from "./commands/service-commands.ts";
export { installHere } from "./commands/update-commands.ts";
export {
  BUILD as FEATURE_BUILD,
  featuresAtStart,
  PIECES,
  type Piece,
  pieceState,
  readFeatures,
  resetFeatures,
} from "./features.ts";
export { checkName, portableName } from "./files/names.ts";
export { type Deletion, listTrash } from "./files/trash.ts";
export { closeTrashIndexAt, trashIndexAt } from "./files/trash-index.ts";
export {
  candidates as filingCandidates,
  dayPassagesForMeaning,
  judge as judgeFilingMeaning,
  type MeaningCut,
  type MeaningVerdict,
  meaningEligible,
  type PassageLang,
  passageLang,
} from "./filing/meaning.ts";
export { DAILY_TOPICS_MS, dailyTopicRun, dailyTopicRunIfDue } from "./graph/service.ts";
export { AGENT_RULES, BACKING } from "./guide/agents.ts";
export {
  type GuideOptions,
  guestData,
  guideData,
  guideMarkdown,
  helpData,
} from "./guide/generate.ts";
export {
  ChannelClosed,
  type CloseReason,
  RequestAborted,
  RequestFailed,
  RequestTimedOut,
  RequestTooLarge,
  WindowChannel,
} from "./helper/channel.ts";
export {
  DROPPED_EVENT,
  type Event as HelperEvent,
  LINK_ASKED_EVENT,
  MENU_CHOSEN_EVENT,
  MENU_ID,
  MENU_ITEM,
  MENU_LIST_FIELDS,
  MENU_MOST,
  STAGE_ASK_EVENT,
  STAGE_DROPPED_EVENT,
  STAGE_LIMIT,
  STAGED_EVENT,
  TITLE_FOR_EVENT,
  WINDOW_VERSION,
} from "./helper/frames.ts";
export { JobRoute, type JobRunner } from "./helper/job.ts";
export {
  WINDOW_SLOT,
  WINDOW_STATE,
  WINDOW_STATE_EVENT,
  WINDOW_STATES,
  type WindowSlot,
  type WindowState,
  type WindowStates,
} from "./helper/window-state.ts";
export {
  type BlockChange,
  type BlockKind,
  type DiffBlock,
  type DiffPart,
  type DiffUnit,
  diffNotes,
  type NoteDiff,
  type PropertyChange,
} from "./history/diff.ts";
export {
  type Checkpoint,
  type HistoryState,
  SESSION_IDLE_MS,
  VaultHistory,
} from "./history/history.ts";
export {
  describe as describeCertificate,
  dueForRenewal,
  HOST as HTTPS_HOST,
  makeAuthority,
  makeServer,
  RENEW_DAYS,
} from "./https/certs.ts";
export { type MoveOptions, type MoveResult, moveToHttps } from "./https/move.ts";
export {
  APP_TOKEN_RULE,
  clearStarting,
  findNotebooks,
  type Notebook,
  type NotebooksFound,
  notebooksChanged,
  readHttpsAtStart,
  startingRecord,
} from "./https/notebooks.ts";
export {
  AUTHORITY_KEY,
  authorityFile,
  checkKeys,
  type HttpsFile,
  type HttpsNow,
  type HttpsState,
  httpsFile,
  keyNames,
  type ListedAuthority,
  makeKeys,
  NoServerKey,
  readHttps,
  readHttpsFile,
  removeHttps,
  removeOldAuthorities,
  renewServer,
  SERVER_KEY,
  type ServerTls,
  serverFile,
  serverTls,
  withHttpsLock,
  writeHttpsFile,
} from "./https/state.ts";
export { type HttpsOptions, moveOptionsFor, serverHttps } from "./https/terminal.ts";
export { KEY_WAIT, STORE_WAIT } from "./https/waiting.ts";
export { type Backlink, LinkGraph } from "./links/graph.ts";
export { type Mention, mentions, unlinkedMentions } from "./links/mentions.ts";
export { headingKey, LinkResolver, type LinkStatus, type ResolvedLink } from "./links/resolve.ts";
export { pruneIcons, readIconNamed } from "./links/site-icons.ts";
export {
  appPaths,
  installedOpenCode,
  refreshAppAfterUpdate,
  setAppWindowOn,
} from "./macapp/app.ts";
export { openParts, withOpenParts } from "./macapp/open.ts";
export { outsideAddress, textHasOutsideLink } from "./markdown/outside-link.ts";
export {
  type HeadingRef,
  type LinkRef,
  type ParagraphRef,
  type ParsedNote,
  parseNote,
  type TaskRef,
  textOf,
  titleOf,
} from "./markdown/parse.ts";
export { isHeic, PictureCopies } from "./markdown/picture-copies.ts";
export type { CalloutData, Tag, WikiLink } from "./markdown/remark-obsidian.ts";
// Search by meaning (docs/search-by-meaning-plan.md): pieces, their store, the reader, the finder.
export { EXACT_AT_LEAST, Finder, type Found, signBits } from "./meaning/finder.ts";
export {
  type Answering,
  addPieces,
  finderFrom,
  type HereAnswer,
  meaningStatusHere,
  type PieceHashes,
  placed,
  searchHere,
} from "./meaning/here.ts";
export {
  cutNote,
  MAX_PIECES,
  type PassageFacts,
  PIECE_TOKENS,
  type Piece as MeaningPiece,
  piecesOf,
  piecesOfPassage,
} from "./meaning/pieces.ts";
export {
  type MeaningEvent,
  MeaningReader,
  type MeaningReaderOptions,
  readableForMeaning,
} from "./meaning/reader.ts";
export type {
  MeaningAnswer,
  MeaningFound,
  MeaningService,
  MeaningStatus,
} from "./meaning/service.ts";
export {
  MeaningStore,
  type Place as MeaningPlace,
  quantise as quantiseMeaning,
} from "./meaning/store.ts";
export { cutToTokens, ModelTurns, SEARCH_TOKENS } from "./meaning/turns.ts";
export { type AskProgress, forgetAnswers } from "./models/ask.ts";
export {
  type CallResult,
  callModel,
  costMicro,
  KEY_ACCOUNT,
  type KeyReader,
  MODELS,
  type ModelId,
  type ModelReply,
  type ModelTransport,
  modelFor,
  ProviderError,
  PURPOSES,
  type Purpose,
  removed,
  stopCalls,
  useTicket,
} from "./models/call.ts";
export { notifierProgram } from "./notifier/install.ts";
export {
  type Chooser,
  OWN_MESSAGE,
  openChooser,
  otherProgramMessage,
  PanelLimits,
} from "./opened/choose.ts";
export {
  type DefaultApps,
  openDefaultApps,
  readDefaultApp,
} from "./opened/default-app.ts";
export { EarlierSaves } from "./opened/earlier.ts";
export {
  FoundIds,
  type OnThisMac,
  PageLimits,
  type Spawn as FindSpawn,
  SpotlightFinder,
} from "./opened/find.ts";
export { readRevision as openedRevision } from "./opened/grants.ts";
export { GuardedFolders, type GuardedOptions } from "./opened/guarded-find.ts";
export { ownPlacesFor } from "./opened/open.ts";
export { helperPeerCheck, noPeer, type PeerCheck } from "./opened/peer.ts";
export { openedCover } from "./opened/quote-sources.ts";
export { openedKeyPath, openOpenedFile } from "./opened/serve.ts";
export type { Landing, Place, Show, Shown, TabNotice, Tell } from "./opened/show.ts";
export { OpenedWatcher } from "./opened/watch.ts";
export { MACHINE_MONTHS, pruneOutbound, VAULT_MONTHS } from "./outbound/log.ts";
export { PAGE_PROTOCOL } from "./page-protocol.ts";
export {
  BROWSER_NAMES,
  type BrowserFound,
  browserNamed,
  browsersOn,
  macDefaultBrowser,
  macWebApp,
  windowsBrowserFor,
  windowsChoice,
} from "./platform/browsers.ts";
export { timeCloseStep } from "./platform/close-step.ts";
export {
  clearDamagedStart,
  DamagedDatabase,
  damagedWords,
  isDamage,
  lastDamagedStart,
  recordDamagedStart,
  schemaWords,
} from "./platform/damaged-database.ts";
export { refreshLinuxDesktop, refreshWindowsHere } from "./platform/desktop-now.ts";
export { plainText } from "./platform/dialog-text.ts";
export { writeAtomic } from "./platform/linux-desktop.ts";
export { osascriptArgs } from "./platform/macos.ts";
export { APP_ID, APP_NAME } from "./platform/name.ts";
export {
  openSignInPage,
  outOfService,
  type SignInAnswer,
  type Spawner,
  screenEnv,
  signInOpener,
  spawnDetached,
} from "./platform/open-sign-in.ts";
export { platform, platformFor } from "./platform/platform.ts";
export {
  checkPrivate,
  checkPrivateTree,
  makePrivateDir,
  NotPrivate,
  type PrivateReport,
  writePrivateFile,
} from "./platform/private.ts";
export { isBundle, pompomVersion, shipped } from "./platform/shipped.ts";
export {
  type AuthorityFile,
  linuxTrust,
  macTrust,
  nssDatabases,
  type TrustOptions,
  type TrustResult,
  type TrustStore,
} from "./platform/trust.ts";
export {
  type LoginService,
  NotOnThisSystem,
  type Platform,
  type SecretStore,
  type ServiceOptions,
  type ServiceStatus,
  type SystemName,
  systemTitle,
} from "./platform/types.ts";
export {
  linuxWebApp,
  type WebAppLaunch,
  windowsWebApp,
} from "./platform/web-app-desktop.ts";
export {
  powershellEnv,
  powershellLineArgs,
  powershellPath,
} from "./platform/windows-programs.ts";
export {
  endModelWorker,
  endWorker,
  MODEL_END_MS,
  observeWorkerClose,
  stopPlainWorker,
  WorkerExitScope,
  watchLoaded,
} from "./platform/worker-end.ts";
export {
  BoundaryError,
  type Constant,
  captureInput,
  constant,
  type Input,
  join as joinSourced,
  type Receipt,
  type RequestName,
  type Sourced,
  SourcedReads,
  send,
  slice as sliceSourced,
  sourcesOf,
} from "./privacy/boundary.ts";
export {
  applyCancelling,
  cancelClientsBeforeHttps,
  cancellingHeld,
  clientByToken,
  holdCancelling,
  isCancelling,
  refuseAppAtBrowser,
  setAsideUnreadableClients,
  tokenHash,
  touchClient,
} from "./privacy/clients.ts";
export { diagnostic } from "./privacy/diagnostic.ts";
export {
  eventFor,
  LEFT_OUT_NOTICE,
  type Listener,
  mayServeFile,
  runAttached,
  runForClient,
  statusFor,
} from "./privacy/egress.ts";
export { grantsDir, grantsFile, readGrant, useScriptGrantsDir } from "./privacy/grants.ts";
// The PDF job still reads the versions the check asked for, until it goes in 0.1.1 (card 1).
export type { PdfVersionWanted } from "./privacy/quotes.ts";
export { WINDOW_TITLE, windowTitle } from "./privacy/window-title.ts";
export {
  BitTable,
  type NearTable,
  SHORTLIST_MIN,
  SHORTLIST_SHARE,
  shortlistSize,
} from "./related/bits.ts";
export { KeepPartial } from "./related/download.ts";
// Related notes by meaning (docs/related-notes-plan.md): the model sits behind `Embedder`.
export {
  CANDIDATES as RELATED_CANDIDATES,
  findRelated,
  LENGTH_PENALTY,
  type Related,
  scorePair,
  strictness,
} from "./related/find.ts";
export {
  isPiecesReader,
  PiecesWriter,
  passageHash,
  piecesReader,
  rowFromPieces,
  STATS_RECIPE,
} from "./related/from-pieces.ts";
export { LockHeld, takeLock } from "./related/lock.ts";
export {
  DIM as RELATED_DIM,
  NoteTable,
  quantise as quantiseRelated,
  unquantise as unquantiseRelated,
  weightedMean,
} from "./related/maths.ts";
export {
  acceptedModel,
  BGE_M3,
  clearDeclined,
  clearFetchAsked,
  clearWanted,
  declinedAt,
  E5_SMALL,
  fetchAsked,
  type GetOptions,
  getModel,
  getModelFiles,
  isWanted,
  type LoadedModel,
  loadModelFiles,
  loadModelFilesOf,
  MODEL_BYTES,
  MODEL_FILES,
  ModelDamaged,
  type ModelRecord,
  type ModelState,
  markAccepted,
  markDeclined,
  markFetchAsked,
  markWanted,
  modelDir,
  modelDirOf,
  modelState,
  modelStateOf,
  modelUrl,
  modelUrlOf,
  recordBytes,
  recordId,
  recordMB,
  removeModel,
} from "./related/model.ts";
export { passagesOf } from "./related/passages.ts";
export { type Embedder, readNote, textHash, workOutStats } from "./related/read.ts";
export { type ReaderEvent, RelatedReader, readable as relatedReadable } from "./related/reader.ts";
export {
  findHere,
  type ListState,
  type MakeEmbedder,
  type RelatedService,
  type RelatedStatus,
  statusHere,
} from "./related/service.ts";
export { type NoteRow, type Stats, VectorStore } from "./related/store.ts";
export { fakeModel as relatedFakeModel } from "./related/testing.ts";
export {
  blockAnchor,
  fragmentFor,
  headingAnchor,
  type RenderEnvironment,
  type Rendered,
  renderNote,
  sanitiseHtml,
} from "./render/render.ts";
export {
  type CacheOptions,
  cacheDirFor,
  cachePathFor,
  checkCacheOutsideVault,
  lookForCache,
  syncedFolderWarning,
} from "./search/cache.ts";
export {
  type MatchReason,
  type SearchOptions,
  type SearchResult,
  search,
} from "./search/search.ts";
export {
  SearchIndex,
  SLICE_MS,
  type SyncOptions,
  type SyncResult,
  type SyncRun,
} from "./search/store.ts";
export { Keychain, NoTestKeychain, SERVICE as KEYCHAIN_SERVICE } from "./secrets/keychain.ts";
export {
  KEY_VARIABLE,
  NoSecretsStore,
  SecretService,
  takeProviderKey,
} from "./secrets/secret-service.ts";
export { installService, removeService, serviceLabel, serviceStatus } from "./service/launchd.ts";
export { buildLauncher, LAUNCHER_SOURCE, takeListenSockets } from "./service/launcher.ts";
export {
  FIRST_PORT,
  knownPort,
  LAST_PORT,
  myPort,
  pompomAddress,
  portForServe,
  portInUse,
  probePort,
} from "./service/port.ts";
export { keeperRefreshAfter } from "./service/refresh.ts";
export { SERVICE_VARIABLE, takeLogFile } from "./service/windows-run.ts";
export { type NeedsAnswer, needsFilesChanged, type SafeAddress } from "./settings/waiting.ts";
export {
  type PhraseCounter,
  PhraseHolder,
  SupersededError,
} from "./spell/phrase-context.ts";
export { type ParagraphPhrases, yourPhrases } from "./spell/phrases.ts";
export {
  type AmbiguousWhen,
  type ReadWhenOptions,
  readWhen,
  type When,
} from "./tasks/dates.ts";
export {
  type AnswerAction,
  answerReminder,
  checkReminders,
  type Notice,
  type NoticeLater,
} from "./tasks/reminders.ts";
export { BUILT_IN_THREADS, runnerFor } from "./update/builtin-engine.ts";
export { compareVersions } from "./update/release.ts";
export { resolveStable } from "./update/stage.ts";
export { notTheVersion, PROVEN_AFTER_MS, proveTrial } from "./update/trial.ts";
export {
  activateStaged,
  checkDueAt,
  checkForUpdate,
  copyRecordsOrSay,
  finishGoingBack,
  looksOnline,
  readState as readUpdateState,
} from "./update/updater.ts";
export {
  clashKey,
  decodeUrlPath,
  inside,
  isStagingPath,
  notPortable,
  PathError,
  pathKey,
  resolveInVault,
} from "./vault/paths.ts";
export {
  ensureVaultId,
  noteId,
  randomId,
  readSettings,
  SETTINGS_FILE,
  type SettingName,
  type Settings,
  type SettingsRead,
  setSetting,
  vaultId,
  withNoteId,
} from "./vault/settings.ts";
export { Vault, type VaultFile, type VaultScan, vaultRootOf } from "./vault/vault.ts";
export {
  type ChangeOp,
  type ChangeRequest,
  type ChangeResult,
  Journal,
  type PendingChange,
} from "./write/journal.ts";
export { type LockHolder, type LockWaiting, lockPathFor, VaultLock } from "./write/lock.ts";
export type { CallReceipt, CallRecord, CallState } from "./write/records.ts";
export { copyRecordsChecked, Records, sha256, type Version } from "./write/records.ts";
export {
  SERVER_PURPOSE,
  VaultWriter,
  WriteConflict,
  type WriteRequest,
  type WriteResult,
  type WriterOptions,
  type WriteStep,
} from "./write/writer.ts";
