// The update keys' public halves, built into every copy of Pompom (docs/auto-update-plan.md,
// section 2). Written by `pnpm release:keys` on the development Mac on 2026-10-22; the private halves are never
// in the repository: the signing key's is in a Keychain, the recovery key's offline.
import type { Trust } from "./release.ts";

export const BUILT_IN_TRUST: Trust | undefined = {
  recovery: "8GeRgf1Vmenh7XJgiYttiC9l2JpCdVj0liv+HRnw6Io=",
  generation: 1,
  signing: { k1: "42Dlu4I1g13k6FXiAwkOET2yWf88lk4ugyZOIRpUMdw=" },
};
