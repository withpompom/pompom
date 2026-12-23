/** A passage with the matched words marked, from the highlight ranges search returns. */
export function Passage({ text, highlights }: { text: string; highlights: [number, number][] }) {
  const out: (string | { mark: string })[] = [];
  let at = 0;
  for (const [s, e] of [...highlights].sort((a, b) => a[0] - b[0])) {
    if (s < at) continue;
    if (s > at) out.push(text.slice(at, s));
    out.push({ mark: text.slice(s, e) });
    at = e;
  }
  if (at < text.length) out.push(text.slice(at));
  return (
    <>
      {out.map((p, i) =>
        typeof p === "string" ? (
          p
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one fixed passage
          <mark key={i}>{p.mark}</mark>
        ),
      )}
    </>
  );
}
