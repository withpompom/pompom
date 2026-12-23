// Pompom Notifier: shows Pompom's reminders as macOS notifications under Pompom's own name, with
// Done, In 10 minutes, In 1 hour, This evening (before 17:00) and Tomorrow (a notice before a task:
// Got it, In 1 hour and Tomorrow, each snooze only while it comes before the task), and hands your
// answers back. It has no window, reads no files
// and loads nothing. Started by Pompom's server, it talks to it only through its own standard input
// and output, one JSON object a line. Started by macOS because a notification was clicked while the
// server was away, it opens Pompom at that reminder, where you answer it: a link never answers.
import AppKit
import UserNotifications

/// One line to the server.
func say(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj),
    let line = String(data: data, encoding: .utf8)
  else { return }
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

let serving = CommandLine.arguments.contains("--serve")

/// An answer sent to the server, waiting for its outcome: the notification, to put back if needed.
struct Asked {
  let key: String
  let content: UNNotificationContent
  let timer: Timer
}

final class Notifier: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  let center = UNUserNotificationCenter.current()
  var answering: [String: Asked] = [:]

  /// Put a notification back as it was, and open Pompom at its reminder.
  func restore(_ asked: Asked, open: String?) {
    center.add(UNNotificationRequest(identifier: asked.key, content: asked.content, trigger: nil))
    let base = open ?? (asked.content.userInfo["open"] as? String)
    if let base = base, let url = pompomURL(base, id: asked.content.userInfo["id"] as? String) {
      NSWorkspace.shared.open(url)
    }
  }

  func applicationDidFinishLaunching(_ n: Notification) {
    // The delegate and the actions first, so a click that launched us is not lost.
    center.delegate = self
    let done = UNNotificationAction(identifier: "done", title: "Done")
    let snooze = UNNotificationAction(identifier: "snooze", title: "In 10 minutes")
    let tomorrow = UNNotificationAction(identifier: "tomorrow", title: "Tomorrow")
    // A notice before a task answers the notice only: Done there would tick the task early, so it
    // has Got it, and the snoozes that still come back before the task (one category for each).
    let gotIt = UNNotificationAction(identifier: "gotit", title: "Got it")
    let hour = UNNotificationAction(identifier: "hour", title: "In 1 hour")
    let evening = UNNotificationAction(identifier: "evening", title: "This evening")
    center.setNotificationCategories([
      // A task's own reminder: In 1 hour and, before 17:00, This evening, as the server says (B2).
      UNNotificationCategory(
        identifier: "reminder-evening", actions: [done, snooze, hour, evening, tomorrow],
        intentIdentifiers: []),
      UNNotificationCategory(
        identifier: "reminder-hour", actions: [done, snooze, hour, tomorrow], intentIdentifiers: []),
      UNNotificationCategory(identifier: "reminder", actions: [done, snooze, tomorrow], intentIdentifiers: []),
      UNNotificationCategory(identifier: "notice", actions: [], intentIdentifiers: []),
      UNNotificationCategory(identifier: "before", actions: [gotIt, hour, tomorrow], intentIdentifiers: []),
      UNNotificationCategory(identifier: "before-hour", actions: [gotIt, hour], intentIdentifiers: []),
      UNNotificationCategory(identifier: "before-only", actions: [gotIt], intentIdentifiers: []),
    ])
    center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in self.report() }
    if serving { readInput() }
  }

  /// Whether macOS lets Pompom show notifications, as the server needs to know.
  func report() {
    center.getNotificationSettings { s in
      let auth: String
      switch s.authorizationStatus {
      case .authorized, .provisional, .ephemeral: auth = "allowed"
      case .denied: auth = "denied"
      default: auth = "undecided"
      }
      say(["ev": "ready", "auth": auth])
    }
  }

  func readInput() {
    DispatchQueue.global().async {
      while let line = readLine() {
        guard let data = line.data(using: .utf8),
          let msg = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let op = msg["op"] as? String
        else { continue }
        DispatchQueue.main.async { self.handle(op, msg) }
      }
      // The server went away: so does the notifier. Delivered notifications stay, and answers
      // still waiting for an outcome are put back, with Pompom opened at them.
      DispatchQueue.main.async {
        for (_, asked) in self.answering {
          asked.timer.invalidate()
          self.restore(asked, open: nil)
        }
        self.answering.removeAll()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { NSApp.terminate(nil) }
      }
    }
  }

  /// Which answers a notification has: a reminder's, with the snoozes the server names; a notice's
  /// Got it with the snoozes the server says still come before the task; or none for a plain notice.
  func category(_ msg: [String: Any]) -> String {
    guard msg["id"] is String else { return "notice" }
    let later = Set((msg["later"] as? [String]) ?? [])
    guard msg["before"] as? Bool == true else {
      if later.contains("evening") { return "reminder-evening" }
      return later.contains("hour") ? "reminder-hour" : "reminder"
    }
    if later.contains("tomorrow") && later.contains("hour") { return "before" }
    return later.contains("hour") ? "before-hour" : "before-only"
  }

  func handle(_ op: String, _ msg: [String: Any]) {
    switch op {
    case "show":
      guard let key = msg["key"] as? String, let title = msg["title"] as? String,
        let body = msg["body"] as? String
      else { return }
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      content.sound = .default
      // Only an opaque id and where Pompom is: never a path, a title or any words of the note.
      var info: [String: String] = [:]
      if let id = msg["id"] as? String { info["id"] = id }
      if let open = msg["open"] as? String { info["open"] = open }
      content.userInfo = info
      content.categoryIdentifier = category(msg)
      // Each show is acknowledged by its request number, so the server knows it was shown or not.
      let req = (msg["req"] as? Int) ?? 0
      center.add(UNNotificationRequest(identifier: key, content: content, trigger: nil)) { err in
        say(["ev": err == nil ? "shown" : "failed", "req": req])
      }
    case "retract":
      let keys = (msg["keys"] as? [String]) ?? []
      center.removeDeliveredNotifications(withIdentifiers: keys)
      center.removePendingNotificationRequests(withIdentifiers: keys)
    case "keep":
      // After a restart or once nothing is open: what Pompom no longer has open leaves
      // Notification Centre.
      let keep = Set((msg["keys"] as? [String]) ?? [])
      center.getDeliveredNotifications { delivered in
        let stale = delivered.map { $0.request.identifier }.filter { !keep.contains($0) }
        if !stale.isEmpty { self.center.removeDeliveredNotifications(withIdentifiers: stale) }
      }
    case "outcome":
      // How an answer turned out. Carried out: the notification goes. Not (the task changed, or
      // the reminder is unknown): it is put back, and Pompom opens at it to finish by hand.
      guard let id = msg["id"] as? String, let asked = answering.removeValue(forKey: id) else { return }
      asked.timer.invalidate()
      if msg["ok"] as? Bool == true {
        center.removeDeliveredNotifications(withIdentifiers: [asked.key])
      } else {
        restore(asked, open: msg["open"] as? String)
      }
    case "status":
      report()
    default:
      break
    }
  }

  func userNotificationCenter(
    _ c: UNUserNotificationCenter, willPresent n: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    done([.banner, .list, .sound])
  }

  func userNotificationCenter(
    _ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    let info = r.notification.request.content.userInfo
    let id = info["id"] as? String
    let open = info["open"] as? String
    let action: String
    switch r.actionIdentifier {
    case "done", "snooze", "tomorrow", "gotit", "hour", "evening": action = r.actionIdentifier
    default: action = "open"
    }
    if serving, let id = id, action != "open" {
      // Kept until the server says how it went; no word within 10 seconds counts as not done.
      let key = r.notification.request.identifier
      let content = r.notification.request.content
      let timer = Timer.scheduledTimer(withTimeInterval: 10, repeats: false) { _ in
        if let asked = self.answering.removeValue(forKey: id) { self.restore(asked, open: nil) }
      }
      answering[id] = Asked(key: key, content: content, timer: timer)
      say(["ev": "answer", "id": id, "action": action])
    } else if let base = open, let url = pompomURL(base, id: id) {
      // Clicked, or answered while the server was away: Pompom opens at the reminder, to answer.
      NSWorkspace.shared.open(url)
    }
    if !serving {
      c.removeDeliveredNotifications(withIdentifiers: [r.notification.request.identifier])
    }
    done()
    if !serving { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { NSApp.terminate(nil) } }
  }

  /// Only Pompom's own address on this Mac, with the reminder's id: nothing else is ever opened.
  /// Once moved to HTTPS, `https://pompom.localhost`; before, the plain addresses it had.
  func pompomURL(_ base: String, id: String?) -> URL? {
    guard let u = URL(string: base), let h = u.host,
      (u.scheme == "https" && h == "pompom.localhost")
        || (u.scheme == "http" && (h == "127.0.0.1" || h == "pompom.localhost"))
    else { return nil }
    var s = base.hasSuffix("/") ? String(base.dropLast()) : base
    if let id = id, id.range(of: "^[A-Za-z0-9_-]{8,64}$", options: .regularExpression) != nil {
      s += "/#/r/\(id)"
    }
    return URL(string: s)
  }
}

let app = NSApplication.shared
let notifier = Notifier()
app.delegate = notifier
app.setActivationPolicy(.accessory)
// Started by hand to ask for permission: give macOS time to show its question, then leave.
if !serving && !CommandLine.arguments.contains("--wait") {
  DispatchQueue.main.asyncAfter(deadline: .now() + 120) { NSApp.terminate(nil) }
}
app.run()
