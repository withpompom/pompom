// Child fixtures do not load Vitest's setup. Match its isolated Windows platform answers before
// opening a writer or history: no registry lookup and no PowerShell ACL reads in these tests.
if (process.platform === "win32") {
  const { gitDirs, useStandIns, useAclAnswer } = await import(
    "../packages/core/src/platform/windows.ts"
  );
  useStandIns({ gitDirs: gitDirs() });
  const me = "S-1-5-21-0-0-0-1000";
  useAclAnswer((paths) => ({
    me,
    acls: paths.map((path) => ({ path, owner: me, rules: [[me, "Allow", 0x1f01ff, 0]] })),
  }));
}

export {};
