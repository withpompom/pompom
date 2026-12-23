import { beforeEach, describe, expect, test, vi } from "vitest";
import { type AskAnswer, askAnnouncement, askFooter, askFor, kindLabel } from "./AskView.tsx";
import { CommandFailed, call } from "./api.ts";

vi.mock("./api.ts", () => ({
  call: vi.fn(),
  CommandFailed: class extends Error {
    code: string;
    data: Record<string, string>;
    constructor(e: { code: string; message: string; data?: Record<string, string> }) {
      super(e.message);
      this.code = e.code;
      this.data = e.data ?? {};
    }
  },
}));

// A block, not an arrow returning the mock: a function returned from beforeEach runs as cleanup.
beforeEach(() => {
  vi.mocked(call).mockReset();
});

describe("Ask's provider check", () => {
  test("waits for the outstanding status and asks nothing without a key", async () => {
    let release!: (status: { keySet: boolean }) => void;
    const status = new Promise<{ keySet: boolean }>((r) => {
      release = r;
    });
    const answer = askFor("What did I decide?", status);
    expect(call).not.toHaveBeenCalled();
    release({ keySet: false });
    expect(await answer).toEqual({
      status: "failed",
      question: "What did I decide?",
      message: "Add your Anthropic API key in Settings to ask.",
    });
    expect(call).not.toHaveBeenCalled();
  });

  test("asks once after status confirms a key", async () => {
    const result = { found: false };
    vi.mocked(call).mockResolvedValue(result);
    expect(await askFor("Why?", Promise.resolve({ keySet: true }))).toEqual({
      status: "done",
      answer: result,
    });
    expect(call).toHaveBeenCalledExactlyOnceWith("ask", { question: "Why?" }, undefined);
  });

  test("a status check that fails goes ahead, and the server says what it needs", async () => {
    const status = Promise.reject(new Error("offline"));
    void status.catch(() => {});
    await askFor("Why?", status);
    expect(call).toHaveBeenCalledExactlyOnceWith("ask", { question: "Why?" }, undefined);
  });

  test("a question closed or replaced while status was pending asks nothing", async () => {
    let release!: (status: { keySet: boolean }) => void;
    const status = new Promise<{ keySet: boolean }>((r) => {
      release = r;
    });
    let current = true;
    const answer = askFor("Why?", status, () => current);
    expect(call).not.toHaveBeenCalled();
    current = false;
    release({ keySet: true });
    expect(await answer).toBeUndefined();
    expect(call).not.toHaveBeenCalled();
  });

  test("quoted words go with their note's path, apart from the typed question", async () => {
    vi.mocked(call).mockResolvedValue({ found: false });
    await askFor("Is it true?", Promise.resolve({ keySet: true }), () => true, {
      text: "a learned simulator",
      from: "World models.md",
    });
    expect(call).toHaveBeenCalledWith(
      "ask",
      {
        question: "Is it true?",
        about: "a learned simulator",
        from: "World models.md",
      },
      undefined,
    );
  });

  test("Escape's signal goes with the question, so leaving stops the request", async () => {
    vi.mocked(call).mockResolvedValue({ found: false });
    const stop = new AbortController();
    await askFor("Why?", Promise.resolve({ keySet: true }), () => true, undefined, {
      signal: stop.signal,
    });
    expect(call).toHaveBeenCalledExactlyOnceWith("ask", { question: "Why?" }, stop.signal);
  });
});

test('an agent\'s note you have edited reads who made it (23 November 2026, "a")', () => {
  expect(kindLabel({ kind: "agent", madeBy: "claude-code", editedByYou: true })).toBe(
    "Made by claude-code, edited by you",
  );
  expect(kindLabel({ kind: "agent", editedByYou: true })).toBe("Made by an agent, edited by you");
  expect(kindLabel({ kind: "agent", madeBy: "claude-code" })).toBe("An agent's note");
  expect(kindLabel({ kind: "yours" })).toBe("Your note");
});

describe("Ask Pompom says who answered (29 November 2026)", () => {
  const answer = (over: Partial<AskAnswer> = {}): AskAnswer => ({
    found: true,
    question: "What did I decide?",
    phrases: [],
    segments: [],
    sources: [],
    removed: 0,
    notesSent: 3,
    ...over,
  });

  test("the footer of an answer starts with who answered, and says where the notes went", () => {
    expect(askFooter({ status: "done", answer: answer({ costMicro: 10_000 }) }, "Claude")).toBe(
      "Answered by Claude, from 3 notes sent to it. Private notes left out · about $0.01.",
    );
    expect(askFooter({ status: "done", answer: answer({ notesSent: 1 }) }, "Claude")).toBe(
      "Answered by Claude, from 1 note sent to it. Private notes left out.",
    );
  });

  test("a screen reader hears who answered", () => {
    const sources = [{ n: 1 }, { n: 2 }] as AskAnswer["sources"];
    expect(askAnnouncement({ status: "done", answer: answer({ sources }) }, "Claude")).toBe(
      "Answer from Claude ready, 2 sources.",
    );
  });

  test("with no answer, nobody is named as answering", () => {
    expect(askFooter({ status: "done", answer: answer({ found: false }) }, "Claude")).toBe(
      "Private notes are never sent.",
    );
    expect(askFooter({ status: "working", question: "Why?" }, "Claude")).toBe(
      "Private notes are never sent.",
    );
  });
});
