import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { everyChoices, writeEvery } from "./remindEarlier.ts";

/** Enough of a view for writeEvery: its state, and each dispatch applied and counted. */
function fakeView(doc: string) {
  let state = EditorState.create({ doc });
  let dispatched = 0;
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorView["dispatch"]>[0]) {
      dispatched++;
      state = state.update(spec as never).state;
    },
  } as unknown as EditorView;
  return { view, text: () => state.doc.toString(), dispatched: () => dispatched };
}

describe("Every one writes only the notice (reminders A4, the Claude review)", () => {
  it("keeps the rule's own words when they are not Pompom's standard form", () => {
    const line = "- [ ] 09:00 Bins out 🔁 every week on Monday · k7q2xd · 2026-11-02";
    const v = fakeView(line);
    expect(writeEvery(v.view, 0, line, { hours: 1 })).toBe(true);
    expect(v.text()).toBe(
      "- [ ] 09:00 Bins out 🔁 every week on Monday, 1 hour before · k7q2xd · 2026-11-02",
    );
    const now = v.text();
    expect(writeEvery(v.view, 0, now, null)).toBe(true);
    expect(v.text()).toBe(line);
  });

  it("writes the Chinese forms after a Chinese rule", () => {
    const line = "- [ ] 09:00 倒垃圾 🔁 每周一 · k7q2xd · 2026-11-02";
    const v = fakeView(line);
    writeEvery(v.view, 0, line, { hours: 1 });
    expect(v.text()).toBe("- [ ] 09:00 倒垃圾 🔁 每周一，提前1小时 · k7q2xd · 2026-11-02");
  });

  it("choosing the notice already set writes nothing and adds no Cmd-Z step", () => {
    const line = "- [ ] 09:00 Bins out 🔁 every Monday, 1 hour before · k7q2xd · 2026-11-02";
    const v = fakeView(line);
    expect(writeEvery(v.view, 0, line, { hours: 1 })).toBe(true);
    expect(v.dispatched()).toBe(0);
  });

  it("gives no hint of this one's time when this one has its own bracket", () => {
    const plain = "- [ ] 09:00 Bins out 🔁 every Monday · k7q2xd · 2026-11-02";
    expect(everyChoices(plain, "09:00").find((c) => c.id === "hour")?.at).toEqual({
      day: "2026-11-02",
      time: "08:00",
    });
    const own = `${plain} (@2026-11-01 20:00)`;
    expect(everyChoices(own, "09:00").find((c) => c.id === "hour")?.at).toBeUndefined();
  });

  it("hints from the occurrence's own day when it was moved off its scheduled date (Codex's review)", () => {
    const line = "- [ ] 09:00 Bins out 🔁 every Monday · k7q2xd · 2026-11-02";
    expect(everyChoices(line, "09:00", "2026-11-03").find((c) => c.id === "day")?.at).toEqual({
      day: "2026-11-02",
      time: "09:00",
    });
  });

  it("an hour's notice on a task with no time is off for that reason", () => {
    const line = "- [ ] Bins out 🔁 every Monday · k7q2xd · 2026-11-02";
    expect(everyChoices(line).find((c) => c.id === "hour")?.off).toBe("The task has no time");
    expect(everyChoices(line).find((c) => c.id === "day")?.off).toBeUndefined();
  });
});
