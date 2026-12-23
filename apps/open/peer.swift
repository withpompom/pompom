// pompom-peer (docs/markdown-reader-step3-plan.md, "The server checks the sender"): whether the
// process at the other end of a Unix socket is the genuine Open. Node cannot read a socket's peer,
// so the server hands the accepted connection to this program as file descriptor 3, with Open's
// designated requirement and its executable's path as arguments. It reads the peer's audit token,
// which a reused process id cannot fake, and answers "yes" only if that process's code meets the
// requirement, is signed with the hardened runtime, does not allow other programs to attach to it
// (get-task-allow), and is the installed app's executable. Anything else, or any error, is "no".
import Foundation
import Security

let SOL_LOCAL_: Int32 = 0
let LOCAL_PEERTOKEN_: Int32 = 0x006
let RUNTIME: UInt32 = 0x10000  // kSecCodeSignatureRuntime

func say(_ yes: Bool) -> Never {
  FileHandle.standardOutput.write(Data((yes ? "yes\n" : "no\n").utf8))
  exit(0)
}

let args = CommandLine.arguments
// A fourth argument, when given, is the process id the peer must be (the window copy the server
// started): the audit token's own, which a process holding a copy of the socket cannot share.
guard args.count == 3 || args.count == 4, args[2].hasPrefix("/") else { say(false) }
let wantedPid: Int32? = args.count == 4 ? Int32(args[3]) : nil
if args.count == 4 && (wantedPid ?? 0) <= 0 { say(false) }
let requirementText = args[1]
let expected = URL(fileURLWithPath: args[2]).resolvingSymlinksInPath().path

var token = audit_token_t()
var len = socklen_t(MemoryLayout<audit_token_t>.size)
guard getsockopt(3, SOL_LOCAL_, LOCAL_PEERTOKEN_, &token, &len) == 0 else { say(false) }
let tokenData = withUnsafeBytes(of: &token) { Data($0) }
// The audit token's process id is its sixth word (audit_token_to_pid).
if let wantedPid, Int32(bitPattern: token.val.5) != wantedPid { say(false) }

var code: SecCode?
guard
  SecCodeCopyGuestWithAttributes(
    nil, [kSecGuestAttributeAudit: tokenData] as CFDictionary, [], &code) == errSecSuccess,
  let code
else { say(false) }

var requirement: SecRequirement?
guard
  SecRequirementCreateWithString(requirementText as CFString, [], &requirement) == errSecSuccess,
  let requirement
else { say(false) }
// The running process's code, checked against the requirement as it is now (dynamic validity).
guard SecCodeCheckValidity(code, [], requirement) == errSecSuccess else { say(false) }

var staticCode: SecStaticCode?
guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode else {
  say(false)
}
var info: CFDictionary?
guard
  SecCodeCopySigningInformation(
    staticCode,
    SecCSFlags(rawValue: kSecCSSigningInformation | kSecCSDynamicInformation | kSecCSRequirementInformation),
    &info) == errSecSuccess,
  let dict = info as? [String: Any]
else { say(false) }

// The hardened runtime, from the running code's own status where macOS gives it.
let flags = (dict[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
guard flags & RUNTIME != 0 else { say(false) }
if let entitlements = dict[kSecCodeInfoEntitlementsDict as String] as? [String: Any],
  entitlements["com.apple.security.get-task-allow"] as? Bool == true
{
  say(false)
}

var path: CFURL?
guard SecCodeCopyPath(staticCode, [], &path) == errSecSuccess, let path else { say(false) }
// The bundle's path for an app; its executable is compared, both with links resolved.
let bundle = Bundle(url: path as URL)
let executable = (bundle?.executableURL ?? (path as URL)).resolvingSymlinksInPath().path
say(executable == expected)
