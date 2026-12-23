// Pompom Read (docs/capture-step5-plan.md, part A.1): reads the words in a picture with Apple's
// Vision, on this Mac. Built by Pompom into Contents/Helpers/Pompom Read.app and run in macOS's App
// Sandbox: no network, no writes outside its own container, and one folder it may read, the
// captures folder, written into its entitlements when the app is built (packages/core/src/macapp).
//
// Started by the server's checker or the CLI with `--root <a vault's capture queue>`, it speaks
// section 8's frames on its input and output, one job at a time, until its input closes:
//   read-picture { job, file }  file is an opaque name in <root>/jobs, never a path. Answered by
//                               frames of { part, lines, codes } (each within 64 KB), then
//                               { done, width, height, parts, frames }, or ok false with a reason.
//   read-status { warm? }       its version and Vision's languages; with warm, Vision is loaded.
//   read-cancel { job }         the job in hand stops; it answers ok false, "cancelled".
// A frame out of protocol ends it. It never follows a link, never opens a web address in a code,
// and never writes a file.
import CoreGraphics
import Foundation
import ImageIO
import Vision

let FRAME_VERSION = 1
let MAX_FRAME = 64 * 1024
/** The reader's version: text read under another version is read again (the text store). */
let READ_VERSION = 1
/** A picture larger than this is refused from its header, before decoding. */
let MOST_PIXELS = 40_000_000
/** A file larger than this is not read at all. */
let MOST_BYTES = 200 * 1024 * 1024
/** Jobs waiting behind the one in hand, at most. */
let MOST_WAITING = 4
/** A part's fields are sent once they reach this, so a frame stays under 64 KB. */
let PART_BYTES = 48 * 1024
/** One line's text, at most, in characters (a line longer than a frame is cut). */
let MOST_LINE = 8 * 1024
let LANGUAGES = ["zh-Hans", "zh-Hant", "en-US"]

// MARK: - Frames

let out = FileHandle.standardOutput
let outLock = NSLock()

func send(_ id: Int, ok: Bool, _ fields: [String: Any]) {
  guard let body = try? JSONSerialization.data(withJSONObject: [
    "v": FRAME_VERSION, "id": id, "ok": ok, "fields": fields,
  ]), body.count <= MAX_FRAME else {
    fail(id, "too-large")
    return
  }
  var size = UInt32(body.count).bigEndian
  outLock.lock()
  out.write(Data(bytes: &size, count: 4) + body)
  outLock.unlock()
}

func fail(_ id: Int, _ reason: String) { send(id, ok: false, ["reason": reason]) }

func readExactly(_ n: Int) -> Data? {
  var data = Data()
  while data.count < n {
    let chunk = FileHandle.standardInput.readData(ofLength: n - data.count)
    if chunk.isEmpty { return nil }
    data.append(chunk)
  }
  return data
}

/** The next request, or nil when the input closed. A frame out of protocol ends the process. */
func nextRequest() -> (id: Int, op: String, fields: [String: Any])? {
  guard let head = readExactly(4) else { return nil }
  let size = head.reduce(0) { ($0 << 8) | Int($1) }
  guard size <= MAX_FRAME, let body = readExactly(size),
    let o = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
    o["v"] as? Int == FRAME_VERSION, let id = o["id"] as? Int, let op = o["op"] as? String,
    ["read-picture", "read-status", "read-cancel"].contains(op),
    let fields = o["fields"] as? [String: Any]
  else { exit(2) }
  return (id, op, fields)
}

// MARK: - Where it may read

func argument(_ name: String) -> String? {
  let a = CommandLine.arguments
  guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
  return a[i + 1]
}

guard let rootArg = argument("--root"), rootArg.hasPrefix("/"),
  let rootReal = realpath(rootArg, nil)
else { exit(2) }
let root = String(cString: rootReal)
free(rootReal)
let jobs = root + "/jobs/"

/** A job's file name: lower-case letters, digits and dashes, then an optional extension. */
func validName(_ s: String) -> Bool {
  s.range(of: #"^[a-z0-9-]{8,80}(\.[a-z0-9]{1,8})?$"#, options: .regularExpression) != nil
}

/**
 * The bytes of the job file named `name`, opened without following a link, checked to be a
 * regular file still under the jobs folder after opening; nil when it is not one.
 */
func readJobFile(_ name: String) -> (Data?, String) {
  guard validName(name) else { return (nil, "bad-file") }
  let fd = open(jobs + name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
  guard fd >= 0 else { return (nil, "missing") }
  defer { close(fd) }
  var st = stat()
  guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG else { return (nil, "bad-file") }
  guard st.st_size <= off_t(MOST_BYTES) else { return (nil, "too-large") }
  var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
  guard fcntl(fd, F_GETPATH, &path) != -1, String(cString: path).hasPrefix(jobs) else {
    return (nil, "bad-file")
  }
  var data = Data(count: Int(st.st_size))
  let got = data.withUnsafeMutableBytes { read(fd, $0.baseAddress, Int(st.st_size)) }
  guard got == Int(st.st_size) else { return (nil, "unreadable") }
  return (data, "")
}

// MARK: - Reading

/** The request being performed now, so a cancel can reach it. */
let current = NSLock()
var inHand: (job: String, requests: [VNRequest])?
var cancelled = Set<String>()

/** Oriented size: a picture turned a quarter is shown with its sides swapped. */
func shown(_ w: Int, _ h: Int, _ o: CGImagePropertyOrientation) -> (Int, Int) {
  switch o {
  case .left, .leftMirrored, .right, .rightMirrored: return (h, w)
  default: return (w, h)
  }
}

func clamp(_ x: CGFloat) -> Double { Double(min(1, max(0, x))) }

/** A box from Vision (origin at the bottom left) as fractions with the origin at the top left. */
func box(_ b: CGRect) -> [Double] {
  [clamp(b.minX), clamp(1 - b.maxY), clamp(b.width), clamp(b.height)]
}

func readPicture(_ id: Int, _ fields: [String: Any]) {
  guard let job = fields["job"] as? String, validName(job), let file = fields["file"] as? String
  else { return fail(id, "bad-request") }
  let (data, why) = readJobFile(file)
  guard let data else { return fail(id, why) }
  guard let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
    CGImageSourceGetCount(src) >= 1,
    let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
    let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
    w > 0, h > 0
  else { return fail(id, "not-a-picture") }
  guard w * h <= MOST_PIXELS else { return fail(id, "too-large") }
  let frames = CGImageSourceGetCount(src)
  let orient = (props[kCGImagePropertyOrientation] as? UInt32).flatMap(CGImagePropertyOrientation.init) ?? .up
  guard let image = CGImageSourceCreateImageAtIndex(src, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
  else { return fail(id, "not-a-picture") }

  let text = VNRecognizeTextRequest()
  text.recognitionLevel = .accurate
  text.recognitionLanguages = LANGUAGES
  text.usesLanguageCorrection = false
  let codes = VNDetectBarcodesRequest()
  codes.symbologies = [.qr]
  current.lock()
  if cancelled.remove(job) != nil {
    current.unlock()
    return fail(id, "cancelled")
  }
  inHand = (job, [text, codes])
  current.unlock()
  defer {
    current.lock()
    inHand = nil
    cancelled.remove(job)
    current.unlock()
  }
  do {
    try VNImageRequestHandler(cgImage: image, orientation: orient, options: [:]).perform([text, codes])
  } catch {
    current.lock()
    let wasCancelled = cancelled.contains(job)
    current.unlock()
    return fail(id, wasCancelled ? "cancelled" : "vision")
  }
  current.lock()
  let wasCancelled = cancelled.contains(job)
  current.unlock()
  if wasCancelled { return fail(id, "cancelled") }

  // Lines in Vision's reading order, then the codes, sent in parts within a frame's size.
  var part = 0
  var lines: [[String: Any]] = []
  var found: [[String: Any]] = []
  var bytes = 0
  func flush() {
    if lines.isEmpty && found.isEmpty { return }
    send(id, ok: true, ["part": part, "lines": lines, "codes": found])
    part += 1
    lines = []
    found = []
    bytes = 0
  }
  for o in text.results ?? [] {
    guard let c = o.topCandidates(1).first else { continue }
    let s = String(c.string.prefix(MOST_LINE))
    if s.isEmpty { continue }
    let size = s.utf8.count * 6 + 120
    if bytes + size > PART_BYTES { flush() }
    lines.append(["text": s, "box": box(o.boundingBox), "confidence": Double(c.confidence)])
    bytes += size
  }
  for o in codes.results ?? [] {
    guard let s = o.payloadStringValue.map({ String($0.prefix(MOST_LINE)) }), !s.isEmpty else { continue }
    let size = s.utf8.count * 6 + 120
    if bytes + size > PART_BYTES { flush() }
    found.append(["kind": "qr", "text": s, "box": box(o.boundingBox)])
    bytes += size
  }
  flush()
  let (sw, sh) = shown(w, h, orient)
  send(id, ok: true, ["done": true, "width": sw, "height": sh, "parts": part, "frames": frames])
}

func status(_ id: Int, _ fields: [String: Any]) {
  var answer: [String: Any] = [:]
  if fields["warm"] as? Bool == true {
    var warmed = false
    // Vision loads its recogniser on the first request; a small blank picture is enough.
    let ctx = CGContext(data: nil, width: 64, height: 32, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    ctx?.setFillColor(gray: 1, alpha: 1)
    ctx?.fill(CGRect(x: 0, y: 0, width: 64, height: 32))
    if let image = ctx?.makeImage() {
      let r = VNRecognizeTextRequest()
      r.recognitionLevel = .accurate
      r.recognitionLanguages = LANGUAGES
      warmed = (try? VNImageRequestHandler(cgImage: image, options: [:]).perform([r])) != nil
    }
    answer["warmed"] = warmed
  }
  let langs = (try? VNRecognizeTextRequest().supportedRecognitionLanguages()) ?? []
  answer["version"] = READ_VERSION
  answer["languages"] = LANGUAGES.filter(langs.contains)
  send(id, ok: true, answer)
}

// MARK: - The loop

// Jobs run one at a time at utility priority, so typing never waits for them; the input is read on
// the main thread, so a cancel reaches a job in hand.
let work = OperationQueue()
work.maxConcurrentOperationCount = 1
work.qualityOfService = .utility

while let r = nextRequest() {
  let (id, op, fields) = (r.id, r.op, r.fields)
  switch op {
  case "read-cancel":
    guard let job = fields["job"] as? String, validName(job) else { exit(2) }
    current.lock()
    if cancelled.count > 64 { cancelled.removeAll() }
    cancelled.insert(job)
    if let h = inHand, h.job == job { h.requests.forEach { $0.cancel() } }
    current.unlock()
    send(id, ok: true, [:])
  case "read-status":
    work.addOperation { status(id, fields) }
  default:
    if work.operationCount > MOST_WAITING { fail(id, "busy"); continue }
    work.addOperation { readPicture(id, fields) }
  }
}
// The input closed: whoever started it has gone, so it goes too, without finishing.
exit(0)
