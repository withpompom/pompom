// Pompom Capture (docs/capture-step5-plan.md, part C items 1 and 2): holds Pompom's own key for
// capturing the screen, and runs macOS's own `screencapture -i` from its own process, so macOS asks
// for Screen Recording once, for Pompom, and keeps the answer across rebuilds signed with the same
// identity (private run notes, 24 November 2026).
//
// Built by Pompom into Contents/Helpers/Pompom Capture.app and started by the server, as its own
// responsible process (Contents/Helpers/pompom-disclaim), so macOS asks about Pompom, never about
// the terminal or the service that started the server. It speaks section 8's frames on its input
// and output until its input closes, then ends:
//   capture-status {}             its version, whether Screen Recording is allowed, the key held.
//   capture-key { key }           holds this key ({ code, mods } as Carbon numbers), or none (null).
//   capture-screen { delay? }     runs the crosshair now; answered { file, copied } or ok false with a
//                                 reason.
//   capture-copy { file, id? }    puts a capture it took in the last minute on the clipboard: the
//                                 picture, the picture as a file, and the capture's id under
//                                 `com.withpompom.capture`.
// and tells, unasked, what the key's press made: `captured { file, copied }` or
// `capture-failed { reason }`.
//
// Copying (docs/capture-step5-plan.md, item 17): the key with Control (Cmd-Ctrl-Shift-7 by default)
// saves and copies; `copied` says the picture is on the clipboard now. Capture keeps each picture's
// bytes a minute, at most four, so the server can ask for it to be copied once it is staged, with
// its id; either way that is done only if nothing was copied since the capture finished, never over
// the user's own copy. Capture never reads the clipboard: Control held as the capture finishes
// makes macOS copy the picture and write no file, which is taken as a cancel (decided 24 November
// 2026: the Captured card's Copy button does it instead).
// A copy carries the picture as a file too, so it pastes into Finder (7 December 2026: "yes,
// freeze build for the Finder copy"): written into the machine folder's `copied`, owner-only and
// kept out of backups, as `<random>/Screen capture <date> at <time>.png`; only Capture's newest
// copy is kept, and it goes on the first hourly look past a day.
// Every capture waits for the user's crosshair or window, and Escape cancels it: nothing is ever
// captured by itself. A picture is written only into the machine folder's `screen-captures`, under
// a random name the server reads once and removes; never anywhere else.
//
// Started with no Pompom on its input (System Settings' Quit & Reopen starts it bare), it finds its
// machine folder from where it lies, notes that in its log, and ends: the server starts its own.
import AppKit
import Carbon.HIToolbox
import CoreGraphics
import Foundation
import Security

let FRAME_VERSION = 1
let MAX_FRAME = 64 * 1024
/** Raised when what it takes or says changes. */
let CAPTURE_VERSION = 2
/** The longest a crosshair may wait for the user, after which it is closed. */
let MOST_WAIT: TimeInterval = 10 * 60
/** The log is started again past this size. */
let MOST_LOG = 256 * 1024
/** A capture's bytes kept for copying: this long, this many, at most this large (capture's limit). */
let KEEP_SECONDS: TimeInterval = 60
let KEEP_MOST = 4
let MOST_PICTURE = 25 * 1024 * 1024
/** The clipboard type that carries a capture's id, so Pompom knows its own picture when pasted. */
let CAPTURE_TYPE = NSPasteboard.PasteboardType("com.withpompom.capture")

// MARK: - Where it lies

/** The machine folder: the app is `<machine>/Pompom.app`, this helper inside it. */
let bundlePath = Bundle.main.bundleURL.standardizedFileURL.path
let suffix = "/Pompom.app/Contents/Helpers/Pompom Capture.app"
guard bundlePath.hasSuffix(suffix) else { exit(2) }
let machine = String(bundlePath.dropLast(suffix.count))
let outDir = machine + "/screen-captures"
/** Where a copied capture is kept as a file while it is on the clipboard, so Finder can paste it. */
let copiedDir = machine + "/copied"
let logPath = machine + "/logs/capture.log"

let iso = ISO8601DateFormatter()
/** One line of what happened: never a file's contents, never anything read from the screen. */
func log(_ s: String) {
  let fm = FileManager.default
  try? fm.createDirectory(atPath: machine + "/logs", withIntermediateDirectories: true,
    attributes: [.posixPermissions: 0o700])
  if let size = (try? fm.attributesOfItem(atPath: logPath))?[.size] as? Int, size > MOST_LOG {
    try? fm.removeItem(atPath: logPath)
  }
  let line = Data("\(iso.string(from: Date())) \(s)\n".utf8)
  let fd = open(logPath, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
  guard fd >= 0 else { return }
  _ = line.withUnsafeBytes { write(fd, $0.baseAddress, line.count) }
  close(fd)
}

/** Whether its input is a pipe or a socket, as the server gives it: else it was started bare. */
func startedByPompom() -> Bool {
  var st = stat()
  guard fstat(0, &st) == 0 else { return false }
  let kind = st.st_mode & S_IFMT
  return kind == S_IFIFO || kind == S_IFSOCK
}

if !startedByPompom() {
  log("started without Pompom (System Settings' Quit & Reopen, say): Pompom starts its own; ending")
  exit(0)
}

// MARK: - Frames

let out = FileHandle.standardOutput
let outLock = NSLock()

func write(_ object: [String: Any]) {
  guard let body = try? JSONSerialization.data(withJSONObject: object), body.count <= MAX_FRAME
  else { return }
  var size = UInt32(body.count).bigEndian
  outLock.lock()
  out.write(Data(bytes: &size, count: 4) + body)
  outLock.unlock()
}

func answer(_ id: Int, ok: Bool, _ fields: [String: Any]) {
  write(["v": FRAME_VERSION, "id": id, "ok": ok, "fields": fields])
}

func event(_ ev: String, _ fields: [String: Any]) {
  write(["v": FRAME_VERSION, "ev": ev, "fields": fields])
}

func readExactly(_ n: Int) -> Data? {
  var data = Data()
  while data.count < n {
    let chunk = FileHandle.standardInput.readData(ofLength: n - data.count)
    if chunk.isEmpty { return nil }
    data.append(chunk)
  }
  return data
}

let OPS: Set<String> = ["capture-status", "capture-key", "capture-screen", "capture-copy"]

/** The next request, or nil when the input closed. A frame out of protocol ends the process. */
func nextRequest() -> (id: Int, op: String, fields: [String: Any])? {
  guard let head = readExactly(4) else { return nil }
  let size = head.reduce(0) { ($0 << 8) | Int($1) }
  guard size <= MAX_FRAME, let body = readExactly(size),
    let o = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
    o["v"] as? Int == FRAME_VERSION, let id = o["id"] as? Int, let op = o["op"] as? String,
    OPS.contains(op), let fields = o["fields"] as? [String: Any]
  else {
    log("a frame out of protocol: ending")
    exit(2)
  }
  return (id, op, fields)
}

/** A whole number from JSON, never a fraction or a Boolean. */
func strictInt(_ x: Any?) -> Int? {
  guard let n = x as? NSNumber, CFGetTypeID(n) == CFNumberGetTypeID(), !CFNumberIsFloatType(n)
  else { return nil }
  return n.intValue
}

// MARK: - Capturing

let state = NSLock()
var inHand = false
/** The crosshair's process while one is open, so an end of Capture ends it too (Codex review). */
var child: Process?
/** The file it is writing, removed if Capture ends before it is read. */
var childFile: String?

/** Set once Capture is ending: no crosshair starts after it (Codex recheck). */
var closing = false

/**
 * Ends an open crosshair and waits for it: Capture never leaves one behind. A start under way
 * holds the lock until its process runs, so it is either seen here or never starts.
 */
func endChild() {
  state.lock()
  closing = true
  let p = child
  let f = childFile
  state.unlock()
  guard let p, p.isRunning else { return }
  p.terminate()
  var end = Date().addingTimeInterval(2)
  while p.isRunning && Date() < end { usleep(20_000) }
  if p.isRunning {
    kill(p.processIdentifier, SIGKILL)
    end = Date().addingTimeInterval(2)
    while p.isRunning && Date() < end { usleep(20_000) }
  }
  if let f { unlink(f) }
}

/**
 * The folder for captures, made owner-only if missing; refused if it is a link, not a folder, or
 * not this person's (Codex review: a link there would send reads and removals elsewhere).
 */
func captureFolderReady() -> Bool { ownFolderReady(outDir) }

/** A capture's file name as Capture makes it: 32 lower-case hexadecimal digits and `.png`. */
func isCaptureName(_ s: String) -> Bool {
  guard s.count == 36, s.hasSuffix(".png") else { return false }
  return s.dropLast(4).allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
}

/** A capture's id as the server gives it: plain letters, digits, `-` and `_`, at most 128. */
func isCaptureId(_ s: String) -> Bool {
  !s.isEmpty && s.utf8.count <= 128
    && s.unicodeScalars.allSatisfy {
      ($0.value < 128) && (CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_")
    }
}

/** A random name for a capture's file: 32 lower-case hexadecimal digits and `.png`. */
func newName() -> String {
  var bytes = [UInt8](repeating: 0, count: 16)
  _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
  return bytes.map { String(format: "%02x", $0) }.joined() + ".png"
}

// MARK: - Copied as a file

/** A copied capture's file is removed on the first sweep past this age (sweeps are hourly). */
let COPIED_KEEP_SECONDS: TimeInterval = 24 * 60 * 60
/** How often the copied captures are looked over for any past their day. */
let COPIED_SWEEP_SECONDS = 60 * 60
/** Time Machine's mark for an item kept out of backups, as `isExcludedFromBackup` sets it. */
let BACKUP_EXCLUDED = "com.apple.metadata:com_apple_backup_excludeItem"
let BACKUP_OWNER = "com.apple.backupd"

/** 32 lower-case hexadecimal digits: the name of a copied capture's own folder. */
func isCopiedFolderName(_ s: String) -> Bool {
  s.count == 32 && s.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
}

/**
 * The name of a copied capture's file exactly as `copiedName` makes it, and nothing else: a
 * picture the user renamed in place is never removed (Codex recheck).
 */
func isCopiedFileName(_ s: String) -> Bool {
  s.range(
    of: #"^Screen capture [0-9]{4}-[0-9]{2}-[0-9]{2} at [0-9]{2}\.[0-9]{2}\.[0-9]{2}\.png$"#,
    options: .regularExpression) != nil
}

/**
 * A folder of this person's, made owner-only if missing, open: its descriptor, or nil if it is a
 * link, not a folder, or not theirs. Judged and made owner-only through the one descriptor that
 * never follows a link, so a folder swapped in after a look is never the one changed (Codex
 * review and recheck). The caller closes it.
 */
func openOwnFolder(_ path: String) -> Int32? {
  var st = stat()
  if lstat(path, &st) != 0 && mkdir(path, 0o700) != 0 { return nil }
  let fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
  guard fd >= 0 else { return nil }
  guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFDIR, st.st_uid == getuid(),
    fchmod(fd, 0o700) == 0
  else {
    close(fd)
    return nil
  }
  return fd
}

/** The same, judged and closed: whether the folder is ready. */
func ownFolderReady(_ path: String) -> Bool {
  guard let fd = openOwnFolder(path) else { return false }
  close(fd)
  return true
}

/** The names in an open folder, read through its own descriptor (never its path). */
func namesIn(_ fd: Int32) -> [String] {
  let copy = dup(fd)
  guard copy >= 0, let d = fdopendir(copy) else {
    if copy >= 0 { close(copy) }
    return []
  }
  defer { closedir(d) }
  var names: [String] = []
  while let e = readdir(d) {
    let name = withUnsafePointer(to: &e.pointee.d_name) {
      $0.withMemoryRebound(to: CChar.self, capacity: Int(MAXPATHLEN)) { String(cString: $0) }
    }
    if name != "." && name != ".." { names.append(name) }
  }
  return names
}

/**
 * Removes one copied capture's folder inside the open `copied` folder, if it is older than `age`
 * seconds (any age at 0) by its own descriptor: only its capture's file (a plain file named as
 * Capture names it), then the folder, which stays if anything else is in it. Nothing recursive,
 * nothing by path, never through a link (Codex recheck).
 */
func removeCopiedFolder(_ root: Int32, _ name: String, olderThan age: TimeInterval, now: Date) {
  let fd = openat(root, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
  guard fd >= 0 else { return }
  var st = stat()
  guard fstat(fd, &st) == 0, st.st_uid == getuid(),
    age <= 0 || now.timeIntervalSince(Date(timeIntervalSince1970: TimeInterval(st.st_mtimespec.tv_sec))) >= age
  else {
    close(fd)
    return
  }
  for n in namesIn(fd) where isCopiedFileName(n) {
    var f = stat()
    guard fstatat(fd, n, &f, AT_SYMLINK_NOFOLLOW) == 0, (f.st_mode & S_IFMT) == S_IFREG else { continue }
    unlinkat(fd, n, 0)
  }
  close(fd)
  unlinkat(root, name, AT_REMOVEDIR)
}

/**
 * Removes the copied captures in `dir` older than `age` seconds (all of them at 0) but `keeping`,
 * and nothing else: only its own folders, by name, each through the descriptor of `dir` as it
 * was judged; a link under such a name is removed as a link. Nothing if `dir` is not a plain
 * owner-only folder of this person's (a link there is never followed).
 */
func pruneCopied(
  in dir: String, olderThan age: TimeInterval, keeping: String? = nil, now: Date = Date()
) {
  guard let root = openOwnFolder(dir) else { return }
  defer { close(root) }
  for name in namesIn(root) where isCopiedFolderName(name) && name != keeping {
    var st = stat()
    guard fstatat(root, name, &st, AT_SYMLINK_NOFOLLOW) == 0 else { continue }
    if (st.st_mode & S_IFMT) == S_IFLNK {
      unlinkat(root, name, 0)
    } else if (st.st_mode & S_IFMT) == S_IFDIR {
      removeCopiedFolder(root, name, olderThan: age, now: now)
    }
  }
}

/** The name Finder gives the pasted file, in the Mac's own time: `Screen capture 2026-12-10 at 09.41.05.png`. */
func copiedName(_ at: Date) -> String {
  let f = DateFormatter()
  f.locale = Locale(identifier: "en_US_POSIX")
  f.dateFormat = "yyyy-MM-dd 'at' HH.mm.ss"
  return "Screen capture " + f.string(from: at) + ".png"
}

/** Whether the open folder carries Time Machine's mark, with Time Machine's own value. */
func backupExcluded(_ fd: Int32) -> Bool {
  let size = fgetxattr(fd, BACKUP_EXCLUDED, nil, 0, 0, 0)
  guard size > 0, size <= 1024 else { return false }
  var buf = [UInt8](repeating: 0, count: size)
  guard fgetxattr(fd, BACKUP_EXCLUDED, &buf, size, 0, 0) == size else { return false }
  let data = Data(buf)
  if let s = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? String {
    return s == BACKUP_OWNER
  }
  return String(data: data, encoding: .utf8) == BACKUP_OWNER
}

/**
 * Keeps the open folder out of Time Machine's backups and checks it took, on the folder as it was
 * judged, never by path (Codex review: a copied capture may show private words, and a backup would
 * outlive it). The mark is the one `isExcludedFromBackup` writes.
 */
func keptOutOfBackups(_ fd: Int32) -> Bool {
  if backupExcluded(fd) { return true }
  guard
    let value = try? PropertyListSerialization.data(
      fromPropertyList: BACKUP_OWNER, format: .binary, options: 0)
  else { return false }
  _ = value.withUnsafeBytes { fsetxattr(fd, BACKUP_EXCLUDED, $0.baseAddress, value.count, 0, 0) }
  return backupExcluded(fd)
}

/**
 * A copied capture's file as staged: kept open by its folders' descriptors until it is on the
 * clipboard or taken back, so taking it back removes exactly the file written (Codex recheck).
 */
final class Staged {
  let root: Int32
  let sub: Int32
  let folder: String
  let name: String
  let url: URL
  let dev: dev_t
  let ino: ino_t
  init(root: Int32, sub: Int32, folder: String, name: String, url: URL, dev: dev_t, ino: ino_t) {
    (self.root, self.sub, self.folder, self.name, self.url, self.dev, self.ino) =
      (root, sub, folder, name, url, dev, ino)
  }
  /** Removes the file written and its folder, through the descriptors it was written through. */
  func takeBack() {
    var st = stat()
    if fstatat(sub, name, &st, AT_SYMLINK_NOFOLLOW) == 0, st.st_dev == dev, st.st_ino == ino {
      unlinkat(sub, name, 0)
    }
    unlinkat(root, folder, AT_REMOVEDIR)
  }
  func close() {
    Darwin.close(sub)
    Darwin.close(root)
  }
}

/**
 * Writes a copied capture's picture as `<dir>/<random>/Screen capture <date> at <time>.png`,
 * every step through the descriptor of the folder above it; nil (and nothing left) if `dir` is
 * not a plain owner-only folder of this person's kept out of backups, or the write failed. Older
 * copies are left for `copyCapture` to remove once this one is on the clipboard. The folders are
 * owner-only; the file is an ordinary picture, since Finder's pasted copy keeps its mode.
 */
func stageCopied(_ bytes: Data, in dir: String, at: Date) -> Staged? {
  guard !bytes.isEmpty, let root = openOwnFolder(dir) else { return nil }
  guard keptOutOfBackups(root) else {
    close(root)
    return nil
  }
  let folder = String(newName().dropLast(4))
  guard mkdirat(root, folder, 0o700) == 0 else {
    close(root)
    return nil
  }
  let sub = openat(root, folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
  guard sub >= 0 else {
    unlinkat(root, folder, AT_REMOVEDIR)
    close(root)
    return nil
  }
  /** Taken back: the folder alone, or the file this call made too. */
  func fail(made name: String?) -> Staged? {
    if let name { unlinkat(sub, name, 0) }
    close(sub)
    unlinkat(root, folder, AT_REMOVEDIR)
    close(root)
    return nil
  }
  let name = copiedName(at)
  let fd = openat(sub, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o644)
  // Never made by this call (it was there already): never removed by it (Codex recheck).
  guard fd >= 0 else { return fail(made: nil) }
  var st = stat()
  var ok = fchmod(fd, 0o644) == 0 && fstat(fd, &st) == 0
  bytes.withUnsafeBytes { raw in
    var off = 0
    while ok && off < raw.count {
      let n = write(fd, raw.baseAddress! + off, raw.count - off)
      if n <= 0 { ok = false } else { off += n }
    }
  }
  if close(fd) != 0 { ok = false }
  guard ok else { return fail(made: name) }
  return Staged(
    root: root, sub: sub, folder: folder, name: name,
    url: URL(fileURLWithPath: dir + "/" + folder + "/" + name), dev: st.st_dev, ino: st.st_ino)
}

/** A copied capture's file on the clipboard, kept so the same capture copied again reuses it. */
struct CopiedFile {
  let folder: String
  let name: String
  let url: URL
  let dev: dev_t
  let ino: ino_t
}

/**
 * Whether a copied file is still the one written: the same plain file, reached through `dir`
 * and its folder without following a link (Codex recheck: never a path that now leads elsewhere).
 */
func stillThere(_ f: CopiedFile, in dir: String) -> Bool {
  guard let root = openOwnFolder(dir) else { return false }
  defer { close(root) }
  let sub = openat(root, f.folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
  guard sub >= 0 else { return false }
  defer { close(sub) }
  var st = stat()
  return fstatat(sub, f.name, &st, AT_SYMLINK_NOFOLLOW) == 0 && (st.st_mode & S_IFMT) == S_IFREG
    && st.st_dev == f.dev && st.st_ino == f.ino
    && f.url.path == dir + "/" + f.folder + "/" + f.name
}

/**
 * Puts a picture on the clipboard as one item: the picture first, the picture as a file (when
 * staged, so it pastes into Finder), and a capture's id. Only if the clipboard's change count is
 * still `expect`, checked last, just before it is cleared, so a copy the user made while the
 * file was written is never replaced (Codex review); and only if the write took. The change count
 * that is Capture's own after, or nil.
 */
func copyToClipboard(
  _ bytes: Data, id: String?, file: URL?, expect: Int?,
  on pb: NSPasteboard = NSPasteboard.general
) -> Int? {
  let item = NSPasteboardItem()
  item.setData(bytes, forType: .png)
  if let file { item.setString(file.absoluteString, forType: .fileURL) }
  if let id { item.setString(id, forType: CAPTURE_TYPE) }
  if let expect, pb.changeCount != expect { return nil }
  let owned = pb.prepareForNewContents(with: .currentHostOnly)
  guard pb.writeObjects([item]) else { return nil }
  return owned
}

/**
 * Copies a capture, as a file too: the file staged (or `reuse`, staged for this capture already
 * and still the same file, so a paste under way keeps its source), then the clipboard, if its
 * change count is still `expect`; then every other copied file is removed, or the one staged here
 * taken back if the clipboard was not written. The clipboard's change count after and the file,
 * or nil. `afterStaging` is the tests' moment between the two. Main thread.
 */
func copyCapture(
  _ bytes: Data, id: String?, at: Date, expect: Int, reuse: CopiedFile? = nil,
  on pb: NSPasteboard = NSPasteboard.general, afterStaging: (() -> Void)? = nil
) -> (count: Int, file: CopiedFile?)? {
  var file = reuse.flatMap { stillThere($0, in: copiedDir) ? $0 : nil }
  let staged = file == nil ? stageCopied(bytes, in: copiedDir, at: at) : nil
  defer { staged?.close() }
  if let s = staged {
    file = CopiedFile(folder: s.folder, name: s.name, url: s.url, dev: s.dev, ino: s.ino)
  }
  if file == nil { log("a copied capture could not be kept as a file; copied as a picture only") }
  afterStaging?()
  guard let count = copyToClipboard(bytes, id: id, file: file?.url, expect: expect, on: pb) else {
    staged?.takeBack()
    return nil
  }
  pruneCopied(in: copiedDir, olderThan: 0, keeping: file?.folder)
  return (count, file)
}

/** Looks the copied captures over every hour on the wall clock, so none outlives its day by much, sleep and restarts included. */
var copiedSweep: DispatchSourceTimer?
func startCopiedSweep() {
  pruneCopied(in: copiedDir, olderThan: COPIED_KEEP_SECONDS)
  let t = DispatchSource.makeTimerSource(queue: .main)
  t.schedule(
    wallDeadline: .now() + .seconds(COPIED_SWEEP_SECONDS), repeating: .seconds(COPIED_SWEEP_SECONDS))
  t.setEventHandler { pruneCopied(in: copiedDir, olderThan: COPIED_KEEP_SECONDS) }
  t.resume()
  copiedSweep = t
}

// MARK: - Copying

/**
 * A capture's picture, kept for copying; `count` is the clipboard's change count as the capture
 * finished (after Capture copied it, if it did): a later change is the user's own copy, which
 * the server's copy never replaces (Claude review).
 */
struct Kept {
  let bytes: Data
  let at: Date
  let count: Int
  /** The picture as a file, if Capture copied it already (the key with Control). */
  let file: CopiedFile?
}
/** Pictures kept for copying, by file name. Used on the main thread only. */
var kept: [String: Kept] = [:]

/** Forgets pictures older than a minute, and the oldest past four. Main thread. */
func pruneKept() {
  let now = Date()
  kept = kept.filter { now.timeIntervalSince($0.value.at) < KEEP_SECONDS }
  while kept.count > KEEP_MOST, let oldest = kept.min(by: { $0.value.at < $1.value.at }) {
    kept.removeValue(forKey: oldest.key)
  }
}

/** Keeps a capture's picture for a minute. Main thread. */
func keep(_ name: String, _ bytes: Data, count: Int, at: Date, file: CopiedFile?) {
  kept[name] = Kept(bytes: bytes, at: at, count: count, file: file)
  pruneKept()
  DispatchQueue.main.asyncAfter(deadline: .now() + KEEP_SECONDS + 1) { pruneKept() }
}

/** A file's bytes, read through a descriptor that never follows a link; nil past capture's limit. */
func readPicture(_ path: String) -> Data? {
  let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
  guard fd >= 0 else { return nil }
  defer { close(fd) }
  var st = stat()
  guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size > 0,
    st.st_size <= MOST_PICTURE
  else { return nil }
  let h = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
  guard let data = try? h.readToEnd(), data.count == Int(st.st_size) else { return nil }
  return data
}

/** What a capture made: the file's name and whether its picture is on the clipboard now. */
struct Made {
  let file: String
  let copied: Bool
}

/**
 * Runs `screencapture -i` once, from this process, and tells `done` what came of it: the file it
 * made, or why there is none ("cancelled", "no-permission", "failed", "busy"). One at a time.
 * With `copy` (the key with Control) the picture is copied too.
 */
func capture(
  delay: Int, copy: Bool = false, _ done: @escaping (_ made: Made?, _ reason: String) -> Void
) {
  state.lock()
  if inHand {
    state.unlock()
    return done(nil, "busy")
  }
  inHand = true
  state.unlock()
  // What came of it is told before another capture may start, so an older capture's end is
  // never told after a newer one's start (Codex recheck).
  let finish: (Made?, String) -> Void = { made, reason in
    done(made, reason)
    state.lock()
    inHand = false
    state.unlock()
  }
  guard captureFolderReady() else {
    log("the folder for captures is not a plain folder of this person's")
    return finish(nil, "failed")
  }
  let name = newName()
  let file = outDir + "/" + name
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  p.arguments = (delay > 0 ? ["-i", "-T", String(delay)] : ["-i"]) + [file]
  // Nothing of the server's environment reaches it (rule 10).
  p.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
  let started = Date()
  /** What the crosshair's end made, on the main thread. */
  func finished(_ proc: Process) {
    let pb = NSPasteboard.general
    /** The clipboard as the capture finished: a later change is someone else's copy. */
    let atFinish = pb.changeCount
    let secs = String(format: "%.1f", Date().timeIntervalSince(started))
    var st = stat()
    if lstat(file, &st) == 0 && (st.st_mode & S_IFMT) == S_IFREG && st.st_size > 0 {
      guard let bytes = readPicture(file) else {
        unlink(file)
        log("a capture could not be read back after \(secs) s")
        return finish(nil, "failed")
      }
      // Copied (the key with Control) only if nothing was copied since the finish (Codex review).
      let at = Date()
      let made = copy ? copyCapture(bytes, id: nil, at: at, expect: atFinish) : nil
      let copied = made != nil
      keep(name, bytes, count: made?.count ?? atFinish, at: at, file: made?.file)
      log(copied ? "captured and copied after \(secs) s" : "captured after \(secs) s")
      return finish(Made(file: name, copied: copied), "")
    }
    unlink(file)
    if proc.terminationStatus == 0 {
      // Escape, or Control held at the finish (macOS's own copy, which writes no file).
      log("cancelled after \(secs) s")
      return finish(nil, "cancelled")
    }
    // Without Screen Recording the crosshair still shows, and the capture fails at the end
    // (the spike, item 2); another app holding the same key makes it give up at once (item 3).
    let allowed = CGPreflightScreenCaptureAccess()
    log("screencapture ended \(proc.terminationStatus) after \(secs) s; recording allowed: \(allowed)")
    finish(nil, allowed ? "failed" : "no-permission")
  }
  p.terminationHandler = { proc in
    state.lock()
    child = nil
    childFile = nil
    let ended = closing
    state.unlock()
    // The clipboard and the kept pictures are the main thread's.
    DispatchQueue.main.async {
      if ended { finish(nil, "failed") } else { finished(proc) }
    }
  }
  // Started under the lock, so Capture's end either sees this crosshair or stops it starting.
  state.lock()
  if closing {
    state.unlock()
    return finish(nil, "failed")
  }
  child = p
  childFile = file
  var ran = true
  do {
    try p.run()
  } catch {
    child = nil
    childFile = nil
    ran = false
  }
  state.unlock()
  if !ran {
    log("screencapture did not start")
    return finish(nil, "failed")
  }
  // A crosshair left waiting is closed after MOST_WAIT, so a capture never holds the key for good.
  DispatchQueue.global().asyncAfter(deadline: .now() + MOST_WAIT) {
    if p.isRunning { p.terminate() }
  }
}

// MARK: - The key

/** Modifiers Carbon names, and nothing else. */
let MODS: UInt32 = UInt32(cmdKey | shiftKey | optionKey | controlKey)
var hotKey: EventHotKeyRef?
/** The same key with Control, which saves and copies (item 17); none when the key has Control already. */
var copyKey: EventHotKeyRef?
var held: (code: UInt32, mods: UInt32)?
/** The ids the two keys are held under: 1 captures, 2 captures and copies. */
let KEY_ID: UInt32 = 1
let COPY_KEY_ID: UInt32 = 2

/**
 * Holds `key` (or none). A key with fewer than two modifiers, or with neither Command nor Control,
 * is refused: it would take a key people type. macOS does not say when another app holds the same
 * key (RegisterEventHotKey answers 0 and both get it, the spike's item 3), so neither can this.
 */
func setKey(_ key: (code: UInt32, mods: UInt32)?) -> Bool {
  if let hotKey { UnregisterEventHotKey(hotKey) }
  if let copyKey { UnregisterEventHotKey(copyKey) }
  hotKey = nil
  copyKey = nil
  held = nil
  guard let key else { return true }
  let count = [cmdKey, shiftKey, optionKey, controlKey].filter { key.mods & UInt32($0) != 0 }.count
  guard key.code < 128, key.mods & ~MODS == 0, count >= 2,
    key.mods & UInt32(cmdKey | controlKey) != 0
  else { return false }
  let id = EventHotKeyID(signature: OSType(0x506F_6D43), id: KEY_ID)  // 'PomC'
  let status = RegisterEventHotKey(key.code, key.mods, id, GetApplicationEventTarget(), 0, &hotKey)
  guard status == noErr else {
    hotKey = nil
    log("the key could not be held (\(status))")
    return false
  }
  held = key
  // The key with Control saves and copies. Not held is no loss: Control at the finish copies too.
  if key.mods & UInt32(controlKey) == 0 {
    let copyId = EventHotKeyID(signature: OSType(0x506F_6D43), id: COPY_KEY_ID)
    let s = RegisterEventHotKey(
      key.code, key.mods | UInt32(controlKey), copyId, GetApplicationEventTarget(), 0, &copyKey)
    if s != noErr {
      copyKey = nil
      log("the key with Control could not be held (\(s))")
    }
  }
  return true
}

func pressed(copy: Bool) {
  // Told first, so the server knows a crosshair is open and waits for it before a restart.
  state.lock()
  let busy = inHand
  state.unlock()
  if !busy { event("capture-open", [:]) }
  capture(delay: 0, copy: copy) { made, reason in
    if let made { event("captured", ["file": made.file, "copied": made.copied]) } else if reason != "busy" {
      event("capture-failed", ["reason": reason])
    }
  }
}

// MARK: - Requests

func handle(_ id: Int, _ op: String, _ fields: [String: Any]) {
  switch op {
  case "capture-status":
    var key: Any = NSNull()
    if let held { key = ["code": Int(held.code), "mods": Int(held.mods)] }
    answer(id, ok: true, [
      "version": CAPTURE_VERSION, "recording": CGPreflightScreenCaptureAccess(), "key": key,
    ])
  case "capture-key":
    guard Set(fields.keys) == ["key"] else { return answer(id, ok: false, ["reason": "bad-request"]) }
    if fields["key"] is NSNull {
      _ = setKey(nil)
      return answer(id, ok: true, ["held": false])
    }
    guard let k = fields["key"] as? [String: Any], Set(k.keys) == ["code", "mods"],
      let code = strictInt(k["code"]), let mods = strictInt(k["mods"]), (0..<128).contains(code),
      (0...Int(MODS)).contains(mods)
    else { return answer(id, ok: false, ["reason": "bad-request"]) }
    if setKey((UInt32(code), UInt32(mods))) { answer(id, ok: true, ["held": true]) } else {
      answer(id, ok: false, ["reason": "refused"])
    }
  case "capture-copy":
    // A capture's picture onto the clipboard, with its id, once the server has staged it.
    let keys = Set(fields.keys)
    guard keys.contains("file"), keys.isSubset(of: ["file", "id"]),
      let file = fields["file"] as? String, isCaptureName(file)
    else { return answer(id, ok: false, ["reason": "bad-request"]) }
    var captureId: String?
    if keys.contains("id") {
      guard let s = fields["id"] as? String, isCaptureId(s) else {
        return answer(id, ok: false, ["reason": "bad-request"])
      }
      captureId = s
    }
    pruneKept()
    guard let k = kept.removeValue(forKey: file) else {
      return answer(id, ok: false, ["reason": "gone"])
    }
    // Written (again, if copied already) only if nothing was copied since the capture finished,
    // never over what the user copied after it, whichever asked for the copy (Claude review).
    // The same file again if Capture copied it already, so a paste under way keeps its source.
    guard copyCapture(k.bytes, id: captureId, at: k.at, expect: k.count, reuse: k.file) != nil else {
      return answer(id, ok: false, ["reason": "changed"])
    }
    answer(id, ok: true, ["copied": true])
  default:  // capture-screen
    let keys = Set(fields.keys)
    guard keys.isSubset(of: ["delay"]) else { return answer(id, ok: false, ["reason": "bad-request"]) }
    var delay = 0
    if keys.contains("delay") {
      guard let d = strictInt(fields["delay"]), (0...10).contains(d) else {
        return answer(id, ok: false, ["reason": "bad-request"])
      }
      delay = d
    }
    capture(delay: delay) { made, reason in
      if let made { answer(id, ok: true, ["file": made.file, "copied": made.copied]) } else {
        answer(id, ok: false, ["reason": reason])
      }
    }
  }
}

// MARK: - Start

final class Delegate: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ n: Notification) {
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, ev, _ in
      // Which of the two keys: the one with Control copies too.
      var hk = EventHotKeyID()
      let got = GetEventParameter(
        ev, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
        MemoryLayout<EventHotKeyID>.size, nil, &hk)
      let copy = got == noErr && hk.id == COPY_KEY_ID
      DispatchQueue.main.async { pressed(copy: copy) }
      return noErr
    }, 1, &spec, nil, nil)
    log("started, version \(CAPTURE_VERSION), recording allowed: \(CGPreflightScreenCaptureAccess())")
    // Copied captures past their day go now and hourly; a younger one may still be on the clipboard.
    startCopiedSweep()
    // Requests are read on their own thread and carried out on the main one, where the key lives.
    Thread.detachNewThread {
      while let r = nextRequest() {
        DispatchQueue.main.async { handle(r.id, r.op, r.fields) }
      }
      // The input closed: whoever started it has gone, so it goes too, and its crosshair.
      endChild()
      exit(0)
    }
  }
}

signal(SIGPIPE, SIG_IGN)
// Ended by the server (SIGTERM): the crosshair goes with it.
signal(SIGTERM, SIG_IGN)
let ending = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
ending.setEventHandler {
  endChild()
  exit(0)
}
ending.resume()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Delegate()
app.delegate = delegate
app.run()
