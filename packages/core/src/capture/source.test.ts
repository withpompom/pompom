// A captured file's place as a privacy rule (source.ts): inside the vault it keeps the vault's
// privacy, by its path as given or its real path, failing closed; outside, its place says nothing.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { policyFromSettings } from "../privacy/classify.ts";
import { insideById, plainWindowsPath, privateSource } from "./source.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-source-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const root = join(work, "vault");
const outside = join(work, "elsewhere");
for (const d of [join(root, "Private"), join(root, "Notes"), outside])
  mkdirSync(d, { recursive: true });
const policy = policyFromSettings(Buffer.from("version: 1\nprivate_tags: [health]\n"));
const put = (path: string, text: string) => {
  writeFileSync(path, text);
  return path;
};
const at = (path: string) => privateSource(root, policy, path);

describe("a file from inside the vault", () => {
  test("anything in the Private folder is private, a PDF or a note", () => {
    expect(at(put(join(root, "Private", "scan.pdf"), "%PDF-1.4 nothing to see"))).toBe(true);
    expect(at(put(join(root, "Private", "Plain.md"), "# Plain\n\nNo secrets.\n"))).toBe(true);
  });

  test("a note with a private tag is private; a public note is not", () => {
    expect(at(put(join(root, "Notes", "Doctor.md"), "# Doctor\n\n#health visit\n"))).toBe(true);
    expect(at(put(join(root, "Notes", "Shopping.md"), "# Shopping\n\n- eggs\n"))).toBe(false);
  });

  test("any other file in the vault counts as private: only the index knows the notes using it", () => {
    expect(at(put(join(root, "Notes", "photo.png"), "png"))).toBe(true);
    expect(at(put(join(root, "pompom.yaml"), "version: 1\n"))).toBe(true);
  });

  test("the folder's name in another case is the same folder, as on the Mac's disk", () => {
    expect(at(join(root, "private", "scan.pdf"))).toBe(true);
    expect(at(join(root.toUpperCase(), "Private", "scan.pdf"))).toBe(true);
  });

  test("a saved answer counts as private: its privacy comes from the notes it cites", () => {
    const answer =
      '---\nkind: answer\ncites:\n  - "[[Notes/Doctor]]"\ncites_version: 2\n---\n# A\n\nWords.\n';
    expect(at(put(join(root, "Notes", "Answer.md"), answer))).toBe(true);
  });

  test("a note in a hidden folder (the trash) counts as private, whatever its folder inside", () => {
    mkdirSync(join(root, ".trash", "abc", "files", "Private"), { recursive: true });
    expect(
      at(put(join(root, ".trash", "abc", "files", "Private", "Secret.md"), "# Secret\n")),
    ).toBe(true);
  });

  test("the bytes given are the ones judged, not what the file says now", () => {
    const path = put(join(root, "Notes", "Changing.md"), "# Changing\n\nplain\n");
    expect(privateSource(root, policy, path, Buffer.from("# Changing\n\n#health\n"))).toBe(true);
    expect(privateSource(root, policy, path, Buffer.from("# Changing\n\nplain\n"))).toBe(false);
  });

  test("a note that cannot be read counts as private", () => {
    expect(at(join(root, "Notes", "Gone.md"))).toBe(true);
  });
});

// Making links needs a right Windows gives only some accounts.
describe.skipIf(process.platform === "win32")("links either way", () => {
  test("a link outside to a file in Private is private", () => {
    const link = join(outside, "looks-public.pdf");
    symlinkSync(join(root, "Private", "scan.pdf"), link);
    expect(at(link)).toBe(true);
  });

  test("a link in the vault's Private folder to a file outside is private", () => {
    const target = put(join(outside, "plain.txt"), "plain");
    const link = join(root, "Private", "link.txt");
    symlinkSync(target, link);
    expect(at(link)).toBe(true);
  });

  test("through a link to the vault, then a link in Private to a file outside: private", () => {
    const vaultLink = join(work, "alias");
    symlinkSync(root, vaultLink);
    const target = put(join(outside, "report.txt"), "plain");
    symlinkSync(target, join(root, "Private", "report.txt"));
    expect(
      privateSource(realpathSync(root), policy, join(vaultLink, "Private", "report.txt")),
    ).toBe(true);
  });

  test("through a link to the vault, then a folder in Private that is a link outside: private", () => {
    const vaultLink = join(work, "alias2");
    symlinkSync(root, vaultLink);
    mkdirSync(join(outside, "export"), { recursive: true });
    put(join(outside, "export", "report.txt"), "plain");
    symlinkSync(join(outside, "export"), join(root, "Private", "export"));
    expect(
      privateSource(realpathSync(root), policy, join(vaultLink, "Private", "export", "report.txt")),
    ).toBe(true);
  });

  test("judged only if the walk ends at the file read: a link changed meanwhile is private", () => {
    const outsideFile = put(join(outside, "swap.txt"), "plain");
    const st = statSync(join(root, "Private", "scan.pdf"));
    // The file read was the one in Private; the path now leads to a file outside.
    expect(privateSource(root, policy, outsideFile, undefined, { dev: st.dev, ino: st.ino })).toBe(
      true,
    );
    const same = statSync(outsideFile);
    expect(
      privateSource(root, policy, outsideFile, undefined, { dev: same.dev, ino: same.ino }),
    ).toBe(false);
  });

  test("links that never end count as private", () => {
    symlinkSync(join(outside, "loop-b"), join(outside, "loop-a"));
    symlinkSync(join(outside, "loop-a"), join(outside, "loop-b"));
    expect(at(join(outside, "loop-a"))).toBe(true);
  });

  test("the vault reached through a link is still the vault", () => {
    const vaultLink = join(work, "vault-link");
    symlinkSync(root, vaultLink);
    expect(privateSource(vaultLink, policy, join(root, "Private", "scan.pdf"))).toBe(true);
    expect(at(join(vaultLink, "Private", "scan.pdf"))).toBe(true);
  });
});

// macOS reaches the same folder through a firmlink that realpath keeps as spelled: the vault is
// told by what its folder is, not by its spelling (Stream D's review, 21 November 2026).
describe.skipIf(process.platform !== "darwin")("the vault spelled through a macOS firmlink", () => {
  test("a Private file reached through /System/Volumes/Data is private", () => {
    put(join(root, "Private", "Firm.pdf"), "%PDF-1.4");
    const spelled = `/System/Volumes/Data${realpathSync(join(root, "Private", "Firm.pdf"))}`;
    expect(existsSync(spelled)).toBe(true);
    expect(at(spelled)).toBe(true);
    // A public note so spelled is judged as the note it is.
    put(join(root, "Notes", "Open.md"), "# Open\n\nplain\n");
    expect(at(`/System/Volumes/Data${realpathSync(join(root, "Notes", "Open.md"))}`)).toBe(false);
  });
});

// A place whose folders cannot be asked what they are is not known to be outside (Codex review,
// 21 November 2026): private, as anything unresolved is.
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a place that cannot be asked",
  () => {
    test("a file below a folder no one may look into counts as private", () => {
      const shut = join(outside, "shut");
      mkdirSync(join(shut, "inner"), { recursive: true });
      // The file is there: only the shut folder stops it being asked (Codex recheck).
      put(join(shut, "inner", "scan.pdf"), "%PDF-1.4");
      chmodSync(shut, 0o000);
      try {
        expect(at(join(shut, "inner", "scan.pdf"))).toBe(true);
      } finally {
        chmodSync(shut, 0o755);
      }
    });
  },
);

// Each folder on the way up is asked what it is; one that cannot answer, or answers with no
// identity (inode 0), is not known to be outside the vault (Codex recheck, 21 November 2026).
describe("the vault told by identity", () => {
  type Id = { dev: bigint; ino: bigint };
  const root: Id = { dev: 1n, ino: 7n };
  const ids: Record<string, Id> = {
    "/v/Private/a.pdf": { dev: 1n, ino: 9n },
    "/v/Private": { dev: 1n, ino: 8n },
    "/v": { dev: 1n, ino: 7n },
    "/": { dev: 1n, ino: 2n },
    "/o/a.pdf": { dev: 1n, ino: 5n },
    "/o": { dev: 1n, ino: 4n },
  };
  const stat =
    (over: Record<string, Id | "fail"> = {}) =>
    (p: string): Id => {
      const id = over[p] ?? ids[p];
      if (id === undefined || id === "fail") throw new Error(`EACCES ${p}`);
      return id;
    };
  test("inside, outside, and the places that cannot say", () => {
    expect(insideById(root, "/v/Private/a.pdf", stat())).toBe("Private/a.pdf");
    expect(insideById(root, "/o/a.pdf", stat())).toBe(null);
    // A folder on the way that cannot be asked.
    expect(insideById(root, "/o/a.pdf", stat({ "/o": "fail" }))).toBe("unknown");
    // A folder on the way with no identity, though the vault has one.
    expect(insideById(root, "/o/a.pdf", stat({ "/o": { dev: 1n, ino: 0n } }))).toBe("unknown");
  });
});

describe("a file from outside the vault", () => {
  test("its place says nothing: the check of its bytes decides", () => {
    expect(at(put(join(outside, "paper.pdf"), "%PDF"))).toBe(false);
    // A folder beside the vault whose name starts the same is not inside it.
    mkdirSync(`${root}-old`, { recursive: true });
    expect(at(put(join(`${root}-old`, "Private.pdf"), "x"))).toBe(false);
  });
});

describe("Windows paths in the system's own namespace", () => {
  test("are read in their ordinary spelling, so the vault is still found", () => {
    expect(plainWindowsPath("\\\\?\\C:\\vault\\Private\\a.pdf", "win32")).toBe(
      "C:\\vault\\Private\\a.pdf",
    );
    expect(plainWindowsPath("//?/C:/vault/a.pdf", "win32")).toBe("C:/vault/a.pdf");
    expect(plainWindowsPath("\\\\?\\UNC\\server\\share\\a.pdf", "win32")).toBe(
      "\\\\server\\share\\a.pdf",
    );
    expect(plainWindowsPath("\\\\.\\C:\\vault\\a.pdf", "win32")).toBe("C:\\vault\\a.pdf");
    expect(plainWindowsPath("C:\\vault\\a.pdf", "win32")).toBe("C:\\vault\\a.pdf");
    // Elsewhere, a name is only a name.
    expect(plainWindowsPath("//?/C:/vault/a.pdf", "darwin")).toBe("//?/C:/vault/a.pdf");
  });
});
