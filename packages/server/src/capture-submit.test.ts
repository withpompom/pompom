// A program's capture admitted before its body is read (docs/capture-step2-plan.md part B): the
// token and append right from the headers, two at once per program, then the body counted to
// 34 MB whatever the request says its length is; the slot given back however the request ends.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { captureAdmission, guestBodyLimit, SUBMIT_BODY } from "./server.ts";

const CLIENTS: Record<string, { id: string; scope: string }> = {
  good: { id: "c1", scope: "append" },
  other: { id: "c2", scope: "append" },
  reader: { id: "c3", scope: "read" },
};

function app() {
  const parsed = vi.fn();
  const refused: string[] = [];
  const a = new Hono();
  const [admit, limit] = captureAdmission(
    (c) => CLIENTS[c.req.header("authorization") ?? ""] ?? null,
    (c, status, outcome) => {
      refused.push(outcome);
      return c.json({ error: { code: status === 401 ? "signed_out" : "refused" } }, status);
    },
  );
  a.post("/guest/capture/submit", admit, limit);
  // The generic guest limit leaves this route to its own admission.
  a.post("/guest/*", guestBodyLimit);
  a.post("/guest/*", async (c) => {
    parsed(await c.req.json());
    return c.json({ received: true, id: "x" });
  });
  return { a, parsed, refused };
}

/** A body that sends its first bytes and then waits until `end` is called. */
function stalled() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      c.enqueue(new TextEncoder().encode('{"kind":"text",'));
    },
  });
  return {
    body,
    end: () => {
      controller.enqueue(new TextEncoder().encode('"text":"hi"}'));
      controller.close();
    },
    fail: () => controller.error(new Error("gone")),
  };
}

const post = (a: Hono, who: string, body: BodyInit, headers: Record<string, string> = {}) =>
  a.request("/guest/capture/submit", {
    method: "POST",
    body,
    duplex: "half",
    headers: { "content-type": "application/json", authorization: who, ...headers },
  } as RequestInit);

describe("admitting a program's capture", () => {
  it("refuses a token that names no approved client, or one without the append right", async () => {
    const { a, parsed, refused } = app();
    expect((await post(a, "nobody", "{}")).status).toBe(401);
    expect((await post(a, "reader", "{}")).status).toBe(401);
    expect(refused).toEqual(["no client", "not append"]);
    expect(parsed).not.toHaveBeenCalled();
  });

  it("two at once per program: a third waits for neither, another program is not held", async () => {
    const { a, parsed } = app();
    const one = stalled();
    const two = stalled();
    const first = post(a, "good", one.body);
    const second = post(a, "good", two.body);
    await new Promise((r) => setTimeout(r, 20));
    const third = await post(a, "good", '{"kind":"text","text":"x"}');
    expect(third.status).toBe(429);
    expect((await post(a, "other", '{"kind":"text","text":"x"}')).status).toBe(200);
    one.end();
    expect((await first).status).toBe(200);
    // The slot came back.
    expect((await post(a, "good", '{"kind":"text","text":"x"}')).status).toBe(200);
    two.fail();
    await second.catch(() => {});
    // A body that broke off gives its slot back too.
    const after = [
      post(a, "good", '{"kind":"text","text":"x"}'),
      post(a, "good", '{"kind":"text","text":"y"}'),
    ];
    expect((await Promise.all(after)).map((r) => r.status)).toEqual([200, 200]);
    expect(parsed).toHaveBeenCalledWith({ kind: "text", text: "hi" });
  });

  it.each(["stated", "chunked"])("counts the body to 34 MB, %s", async (framing) => {
    const { a, parsed } = app();
    const json = '{"kind":"text","text":"x"}';
    const exact = new Uint8Array(SUBMIT_BODY).fill(32);
    exact.set(new TextEncoder().encode(json));
    const send = (bytes: Uint8Array) => {
      let at = 0;
      const body =
        framing === "stated"
          ? bytes
          : new ReadableStream({
              pull(c) {
                if (at === bytes.length) return c.close();
                const end = Math.min(at + 1_048_573, bytes.length);
                c.enqueue(bytes.slice(at, end));
                at = end;
              },
            });
      return post(
        a,
        "good",
        body,
        framing === "stated" ? { "content-length": String(bytes.length) } : {},
      );
    };
    expect((await send(exact)).status).toBe(200);
    expect(parsed).toHaveBeenCalledOnce();
    const over = new Uint8Array(SUBMIT_BODY + 1).fill(32);
    over.set(new TextEncoder().encode(json));
    expect((await send(over)).status).toBe(413);
    expect(parsed).toHaveBeenCalledOnce();
  });

  it("counts the bytes even when the stated length is smaller than the body", async () => {
    const { a, parsed } = app();
    const over = new Uint8Array(SUBMIT_BODY + 1).fill(32);
    let sent = false;
    const body = new ReadableStream({
      pull(c) {
        if (sent) return c.close();
        sent = true;
        c.enqueue(over);
      },
    });
    const r = await post(a, "good", body, { "content-length": "10" });
    expect(r.status).toBe(413);
    expect(parsed).not.toHaveBeenCalled();
  });

  it("refuses a stated length over the limit before reading anything", async () => {
    const { a } = app();
    const s = stalled();
    const r = await post(a, "good", s.body, { "content-length": String(SUBMIT_BODY + 1) });
    expect(r.status).toBe(413);
  });
});

it("a program's two slots are shared by every listener (Codex)", async () => {
  const busy = new Map<string, number>();
  const make = () => {
    const a = new Hono();
    const [admit, limit] = captureAdmission(
      (c) => CLIENTS[c.req.header("authorization") ?? ""] ?? null,
      (c, status) => c.json({ error: { code: "refused" } }, status),
      busy,
    );
    a.post("/guest/capture/submit", admit, limit);
    a.post("/guest/*", async (c) => c.json({ received: true, id: (await c.req.json()).text }));
    return a;
  };
  const tcp = make();
  const socket = make();
  const one = stalled();
  const two = stalled();
  const first = post(tcp, "good", one.body);
  const second = post(socket, "good", two.body);
  await new Promise((r) => setTimeout(r, 20));
  expect((await post(socket, "good", '{"kind":"text","text":"x"}')).status).toBe(429);
  one.end();
  two.end();
  await Promise.all([first, second]);
});
