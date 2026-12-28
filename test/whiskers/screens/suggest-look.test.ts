// What Pompom raises unasked is drawn as a suggestion, dashed agent blue, and what you did said back
// is ink (24 November 2026, through Desk: the table of document numbers' "Move this note to
// Private?" box was drawn as a notice, in ink and solid; every card raised unasked, the same).
// The rule of the visual language (CLAUDE.md, "The visual rule"): the user's words in ink with solid
// lines, anything an agent wrote or suggests in blue with dashed lines. Each element is made here with
// the classes the screens give it (NotePage, MeaningCard, InstallApp, SafeAddress, CommandBar,
// titleLink, offer, GuidelinesNeed), inside the app's own page, so the app's own styles draw it, in
// light and in dark.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** Each element as the screens make it: its markup, and the one inside it whose lines are judged. */
const CASES: Array<{
  name: string;
  html: string;
  judge: string;
  /** agent: dashed agent blue; ink: ink text; solid: a notice, its line solid or none, never dashed. */
  look: "agent" | "ink" | "solid";
  /** Ink text in a solid line (a taken offer's pill). */
  inkLine?: true;
  /** No line at all: words that say what happened, never in the shape of a button. */
  noLine?: true;
}> = [
  {
    name: "the private offer on a note (Move this note to Private?)",
    html: '<section class="draft-notice private-offer"><p>Move this note to Private?</p><div class="draft-actions"><button>Move to Private</button><button>Not now</button></div></section>',
    judge: ".private-offer",
    look: "agent",
  },
  {
    name: "the private offer's answer",
    html: '<section class="draft-notice private-offer"><div class="draft-actions"><button id="judged">Move to Private</button></div></section>',
    judge: "#judged",
    look: "agent",
  },
  {
    name: "a related note in the side rail (suggested by Pompom, not a link anyone made)",
    html: '<a class="backlink related" href="#"><span class="backlink-title">Diffusion policy</span></a>',
    judge: ".backlink.related",
    look: "agent",
  },
  {
    name: "Today's offer of search by meaning",
    html: '<section class="filing-card meaning-card is-offer"><h2 class="rail-title">Search by meaning (suggested)</h2></section>',
    judge: ".meaning-card",
    look: "agent",
  },
  {
    name: "Today's offer of Pompom as an app",
    html: '<section class="filing-card install-app is-offer"><h2 class="rail-title">Pompom as an app</h2></section>',
    judge: ".install-app",
    look: "agent",
  },
  {
    name: "the meaning card once it says what happened (Got it), a notice",
    html: '<section class="filing-card meaning-card"><h2 class="rail-title">Search by meaning</h2></section>',
    judge: ".meaning-card",
    look: "solid",
  },
  {
    name: "the app card once it says what happened (installed), a notice",
    html: '<section class="filing-card install-app"><h2 class="rail-title">Pompom as an app</h2></section>',
    judge: ".install-app",
    look: "solid",
  },
  {
    name: "Today's offer of a safe address",
    html: '<section class="filing-card safe-address"><h2 class="rail-title">A safe address</h2></section>',
    judge: ".safe-address",
    look: "agent",
  },
  {
    name: "the bar's offer of search by meaning",
    html: '<div class="bar-meaning-note bar-meaning-offer is-offer">Search by meaning is off</div>',
    judge: ".bar-meaning-offer",
    look: "agent",
  },
  {
    name: "the bar's row getting the model, after you said yes",
    html: '<div class="bar-meaning-note bar-meaning-offer" role="status">Getting it</div>',
    judge: ".bar-meaning-offer",
    look: "solid",
  },
  {
    // Plain words, no line: a status, never a button's shape (1 December 2026).
    name: "a reminder offer taken (Reminder set), yours now",
    html: '<div class="live-editor"><span class="cm-offer-set">✓ Reminder set</span></div>',
    judge: ".cm-offer-set",
    look: "ink",
    noLine: true,
  },
  {
    name: "the Guidelines note is back, said in ink",
    html: '<li><span class="edit-notice is-said">The Guidelines note is back.</span></li>',
    judge: ".is-said",
    look: "ink",
  },
];

/** Each case's border style, border colour and text colour, beside the theme's agent blue and ink. */
const looks = (page: Page) =>
  page.evaluate((cases) => {
    const probe = (v: string) => {
      const p = document.createElement("span");
      p.style.color = `var(${v})`;
      document.body.append(p);
      const c = getComputedStyle(p).color;
      p.remove();
      return c;
    };
    const agent = probe("--agent");
    const ink = probe("--ink");
    return cases.map((c) => {
      const box = document.createElement("div");
      box.innerHTML = c.html;
      document.body.append(box);
      const el = box.querySelector(c.judge) as HTMLElement;
      const s = getComputedStyle(el);
      const out = {
        name: c.name,
        look: c.look,
        inkLine: c.inkLine ?? false,
        noLine: c.noLine ?? false,
        style: s.borderTopStyle,
        border: s.borderTopColor,
        color: s.color,
        agent,
        ink,
      };
      box.remove();
      return out;
    });
  }, CASES);

describe("what Pompom raises unasked is dashed agent blue; what you did is ink (24 November 2026)", () => {
  test.each(["light", "dark"] as const)("%s", async (scheme) => {
    const w = await watchedPage(h);
    try {
      await w.page.emulateMedia({ colorScheme: scheme });
      await w.page.goto(`${h.server.url}/#/today`);
      await w.page.locator(".filing-card, main").first().waitFor({ timeout: 15_000 });
      for (const l of await looks(w.page)) {
        if (l.look === "agent") {
          expect(l.style, `${l.name}: dashed`).toBe("dashed");
          expect(l.border, `${l.name}: its line agent blue`).toBe(l.agent);
        } else if (l.look === "solid") {
          expect(l.style, `${l.name}: not dashed`).not.toBe("dashed");
        } else {
          expect(l.color, `${l.name}: ink`).toBe(l.ink);
          // Taken, it is yours: ink in a solid line.
          if (l.inkLine) expect(l.style, `${l.name}: solid`).toBe("solid");
          if (l.noLine) expect(l.style, `${l.name}: no line, not a button`).toBe("none");
        }
      }
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });
});
