// The same owner-only access lists in Vitest and its explicitly bootstrapped workers.
export async function testWorkerAcl() {
  if (process.platform !== "win32") return;
  const { gitDirs, useAclAnswer, useStandIns } = await import(
    "../packages/core/src/platform/windows.ts"
  );
  useStandIns({ gitDirs: gitDirs() });
  const me = "S-1-5-21-0-0-0-1000";
  useAclAnswer((paths) => ({
    me,
    acls: paths.map((path) => ({ path, owner: me, rules: [[me, "Allow", 0x1f01ff, 0]] })),
  }));
}
