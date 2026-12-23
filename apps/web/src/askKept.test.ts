import { describe, expect, test } from "vitest";
import type { AskAnswer } from "./AskView.tsx";
import { forgetKeptAsk, KEPT_MS, keepShowing, keptAsk, type Showing } from "./askKept.ts";

const answer = (question: string, thread?: string): AskAnswer =>
  ({
    found: true,
    question,
    phrases: [],
    segments: [],
    sources: [],
    removed: 0,
    thread,
  }) as unknown as AskAnswer;
const showing = (s: Partial<Showing>): Showing => ({
  query: "q",
  asking: undefined,
  earlier: [],
  followText: "",
  withKnowledge: false,
  closed: undefined,
  tab: "answer",
  scrollTop: 0,
  ...s,
});

describe("the conversation the bar brings back (11 November 2026)", () => {
  test("an answer in a thread is kept whole, with the words typed and the place", () => {
    const a = answer("first", "t1");
    keepShowing(
      showing({ asking: { status: "done", answer: a }, followText: "next", scrollTop: 40 }),
      1000,
    );
    expect(keptAsk(1000)).toMatchObject({
      answer: a,
      followText: "next",
      scrollTop: 40,
      earlier: [],
    });
  });

  test("a follow-up stopped by the close: the answer before it, its words back to send", () => {
    const a = answer("first", "t1");
    keepShowing(showing({ asking: { status: "working", question: "again?" }, earlier: [a] }), 1000);
    expect(keptAsk(1000)).toMatchObject({ answer: a, earlier: [], followText: "again?" });
  });

  test("nothing to bring back: no answer, one with no thread, a first question unanswered", () => {
    keepShowing(showing({ asking: { status: "done", answer: answer("x", "t") } }), 0);
    keepShowing(showing({ asking: { status: "done", answer: answer("x") } }), 0);
    expect(keptAsk(0)).toBeUndefined();
    keepShowing(showing({ asking: { status: "working", question: "x" } }), 0);
    expect(keptAsk(0)).toBeUndefined();
  });

  test("an opening with no Ask in it (a search, a paste) leaves the kept one as it is", () => {
    const a = answer("first", "t1");
    keepShowing(showing({ asking: { status: "done", answer: a } }), 0);
    keepShowing(showing({ query: "something else" }), 10);
    expect(keptAsk(10)).toMatchObject({ answer: a, query: "q" });
  });

  test("a conversation closed for good (sent anyway) comes back closed: no way on", () => {
    // The server refuses its follow-ups whatever the bar shows (docs/ask-check-plan.md); once it
    // has said so, the bar keeps saying it.
    const closed = { message: "This question copied a private note.", copied: true as const };
    keepShowing(showing({ asking: { status: "done", answer: answer("x", "t") }, closed }), 0);
    expect(keptAsk(0)?.closed).toEqual(closed);
  });

  test("half an hour from closing, then gone; a new question forgets it at once", () => {
    keepShowing(showing({ asking: { status: "done", answer: answer("x", "t") } }), 0);
    expect(keptAsk(KEPT_MS)).toBeDefined();
    expect(keptAsk(KEPT_MS + 1)).toBeUndefined();
    keepShowing(showing({ asking: { status: "done", answer: answer("x", "t") } }), 0);
    forgetKeptAsk();
    expect(keptAsk(0)).toBeUndefined();
  });
});
