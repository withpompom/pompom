// Ask's answer as it streams (part L): the transport's reading of server-sent events, piece by
// piece, with the same limits as a reply read whole.
import { describe, expect, test } from "vitest";
import { readStream, requestBody } from "./anthropic.ts";

const enc = new TextEncoder();
/** A response whose body arrives in the given byte pieces. */
const streamed = (pieces: Uint8Array[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of pieces) c.enqueue(p);
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
const ev = (type: string, data: Record<string, unknown>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const delta = (text: string) =>
  ev("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
const whole = (texts: string[], stop = "end_turn") =>
  [
    ev("message_start", { message: { usage: { input_tokens: 120 } } }),
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    ...texts.map(delta),
    ev("content_block_stop", { index: 0 }),
    ev("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 42 } }),
    ev("message_stop", {}),
  ].join("");

describe("a streamed reply", () => {
  test("hands each piece of text on as it comes, and returns the whole with its usage", async () => {
    const got: string[] = [];
    const body = await readStream(
      streamed([enc.encode(whole(["Tea ", 'is green [1 "green"].']))]),
      1e6,
      (d) => got.push(d),
    );
    expect(got).toEqual(["Tea ", 'is green [1 "green"].']);
    expect(body.content?.[0]?.text).toBe('Tea is green [1 "green"].');
    expect(body.usage).toEqual({ input_tokens: 120, output_tokens: 42 });
    expect(body.stop_reason).toBe("end_turn");
  });

  test("reads events and Chinese characters split anywhere across pieces", async () => {
    const bytes = enc.encode(whole(["乌龙茶", "要用九十度的水。"]));
    // Every byte its own piece: events, lines and characters all split.
    const pieces = Array.from(bytes, (b) => Uint8Array.of(b));
    const got: string[] = [];
    const body = await readStream(streamed(pieces), 1e6, (d) => got.push(d));
    expect(got.join("")).toBe("乌龙茶要用九十度的水。");
    expect(body.content?.[0]?.text).toBe("乌龙茶要用九十度的水。");
  });

  test("reads lines ending in CRLF", async () => {
    const body = await readStream(
      streamed([enc.encode(whole(["a", "b"]).replace(/\n/g, "\r\n"))]),
      1e6,
      () => {},
    );
    expect(body.content?.[0]?.text).toBe("ab");
  });

  test("a CRLF split between pieces still ends its event (Codex)", async () => {
    const text = whole(["a", "b"]).replace(/\n/g, "\r\n");
    // Split every event between its CR and LF.
    const pieces: Uint8Array[] = [];
    let from = 0;
    for (let at = text.indexOf("\r\n"); at >= 0; at = text.indexOf("\r\n", at + 2)) {
      pieces.push(enc.encode(text.slice(from, at + 1)));
      from = at + 1;
    }
    pieces.push(enc.encode(text.slice(from)));
    const got: string[] = [];
    const body = await readStream(streamed(pieces), 1e6, (d) => got.push(d));
    expect(got).toEqual(["a", "b"]);
    expect(body.usage).toEqual({ input_tokens: 120, output_tokens: 42 });
  });

  test("a malformed event fails the reply rather than being left out (Codex)", async () => {
    const text = `${delta("a")}data: {"type":"content_block_delta",\n\n${ev("message_stop", {})}`;
    await expect(readStream(streamed([enc.encode(text)]), 1e6, () => {})).rejects.toThrow(
      /malformed/,
    );
  });

  test("ignores thinking and other events it does not use", async () => {
    const text = [
      ev("message_start", { message: { usage: { input_tokens: 1 } } }),
      ev("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "hmm" } }),
      ev("ping", {}),
      delta("Yes."),
      ev("message_delta", { delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 2 } }),
      ev("message_stop", {}),
    ].join("");
    const got: string[] = [];
    const body = await readStream(streamed([enc.encode(text)]), 1e6, (d) => got.push(d));
    expect(got).toEqual(["Yes."]);
    expect(body.stop_reason).toBe("max_tokens");
  });

  test("an error event part-way throws, with the error for its kind", async () => {
    const text =
      delta("Half") + ev("error", { error: { type: "overloaded_error", message: "Overloaded" } });
    await expect(readStream(streamed([enc.encode(text)]), 1e6, () => {})).rejects.toMatchObject({
      body: { error: { type: "overloaded_error" } },
    });
  });

  test("a stream that ends before its message does throws", async () => {
    await expect(
      readStream(streamed([enc.encode(delta("Cut off"))]), 1e6, () => {}),
    ).rejects.toThrow(/ended early/);
  });

  test("a reply over the limit is refused rather than read", async () => {
    const text = whole(["x".repeat(5000)]);
    await expect(readStream(streamed([enc.encode(text)]), 1000, () => {})).rejects.toThrow(
      /too large/,
    );
  });

  test("the request asks for a stream only when the answer is read as it comes", () => {
    const bytes = Buffer.from(JSON.stringify({ question: "Tea?", passages: [] }));
    expect(JSON.parse(requestBody("ask.answer", "claude-sonnet-5-5", 100, bytes)).stream).toBe(
      undefined,
    );
    expect(
      JSON.parse(requestBody("ask.answer", "claude-sonnet-5-5", 100, bytes, { stream: true }))
        .stream,
    ).toBe(true);
  });
});
