import { afterEach, describe, expect, it } from "vitest";
import {
  forgetInstallOffer,
  inAppWindow,
  install,
  installState,
  onInstallChange,
  watchInstallOffer,
} from "./installApp.ts";

/** A browser window with display modes, which the test can send events to. */
function fakeWindow(standalone = false) {
  const target = new EventTarget();
  const w = Object.assign(target, {
    matchMedia: (q: string) => ({ matches: standalone && q.includes("standalone") }),
  });
  return w as unknown as Window;
}

/** The offer Chrome and Edge send, answering the confirm with `outcome`. */
function offerEvent(outcome: "accepted" | "dismissed") {
  const e = new Event("beforeinstallprompt", { cancelable: true });
  let prompted = 0;
  Object.assign(e, {
    prompt: async () => {
      prompted++;
      if (prompted > 1) throw new DOMException("already prompted", "InvalidStateError");
    },
    userChoice: Promise.resolve({ outcome }),
  });
  return { e, prompted: () => prompted };
}

afterEach(forgetInstallOffer);

describe("installing Pompom as an app", () => {
  it("keeps the browser's offer, quietly, for Pompom's own button", async () => {
    const w = fakeWindow();
    watchInstallOffer(w);
    let told = 0;
    onInstallChange(() => told++);
    expect(installState(w)).toBe("none");
    const { e, prompted } = offerEvent("accepted");
    w.dispatchEvent(e);
    // The browser's own small offer is held back: the page shows its own.
    expect(e.defaultPrevented).toBe(true);
    expect(installState(w)).toBe("offer");
    expect(told).toBe(1);
    expect(await install()).toBe("accepted");
    expect(prompted()).toBe(1);
    expect(installState(w)).toBe("installed");
    // No second confirm from the same offer.
    expect(await install()).toBe("none");
  });

  it("after a no in the browser's confirm, offers nothing until the browser offers again", async () => {
    const w = fakeWindow();
    watchInstallOffer(w);
    w.dispatchEvent(offerEvent("dismissed").e);
    expect(await install()).toBe("dismissed");
    expect(installState(w)).toBe("none");
    w.dispatchEvent(offerEvent("accepted").e);
    expect(installState(w)).toBe("offer");
  });

  it("a new offer after an install means it was removed: the button comes back (Codex)", async () => {
    const w = fakeWindow();
    watchInstallOffer(w);
    w.dispatchEvent(offerEvent("accepted").e);
    expect(await install()).toBe("accepted");
    expect(installState(w)).toBe("installed");
    w.dispatchEvent(offerEvent("accepted").e);
    expect(installState(w)).toBe("offer");
  });

  it("an install made from the browser's own menu counts too", () => {
    const w = fakeWindow();
    watchInstallOffer(w);
    w.dispatchEvent(offerEvent("accepted").e);
    w.dispatchEvent(new Event("appinstalled"));
    expect(installState(w)).toBe("installed");
  });

  it("offers it on a Mac too, since 0.1 is a web app there (26 November 2026, 4b)", () => {
    // A Mac's Chrome says so in navigator.platform (Codex: without it the test proves nothing).
    const was = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: { ...globalThis.navigator, platform: "MacIntel", userAgent: "" },
      configurable: true,
    });
    try {
      const mac = fakeWindow();
      watchInstallOffer(mac);
      const { e } = offerEvent("accepted");
      mac.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
      expect(installState(mac)).toBe("offer");
    } finally {
      if (was) Object.defineProperty(globalThis, "navigator", was);
    }
  });

  it("shows nothing in the app's own window", () => {
    const app = fakeWindow(true);
    expect(inAppWindow(app)).toBe(true);
    watchInstallOffer(app);
    expect(installState(app)).toBe("app");
  });

  it("the Dock app's window, known by its user agent, never offers to install itself (Dock step 3.5)", () => {
    const tab = fakeWindow();
    const ua =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    expect(inAppWindow(tab, ua)).toBe(false);
    expect(inAppWindow(tab, `${ua} PompomApp/0.1.0`)).toBe(true);
  });
});
