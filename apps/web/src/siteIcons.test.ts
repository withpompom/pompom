// A link's site icon (docs/link-titles-plan.md, section 4.5): its own host's first, else the site
// it belongs to (19 November 2026: a YouTube link on another YouTube address showed only ↗).
import { expect, test } from "vitest";
import { setSiteIcons, siteIconStyle } from "./siteIcons.ts";

const YT = "/api/link/icon/796f75747562652e636f6d";

test("a link on its site's own host, with or without www., takes the icon", () => {
  setSiteIcons([{ host: "youtube.com", address: YT }]);
  expect(siteIconStyle("https://www.youtube.com/watch?v=x")).toBe(`--link-icon:url(${YT})`);
  expect(siteIconStyle("https://youtube.com/watch?v=x")).toBe(`--link-icon:url(${YT})`);
});

test("a link on another host of the same site takes the site's icon when its own host has none", () => {
  setSiteIcons([{ host: "youtube.com", address: YT }]);
  expect(siteIconStyle("https://m.youtube.com/watch?v=x")).toBe(`--link-icon:url(${YT})`);
  expect(siteIconStyle("https://music.youtube.com/watch?v=x")).toBe(`--link-icon:url(${YT})`);
  // YouTube's own short addresses are YouTube's.
  expect(siteIconStyle("https://youtu.be/x")).toBe(`--link-icon:url(${YT})`);
});

test("its own host's icon comes first", () => {
  setSiteIcons([
    { host: "youtube.com", address: YT },
    { host: "music.youtube.com", address: "/music" },
  ]);
  expect(siteIconStyle("https://music.youtube.com/x")).toBe("--link-icon:url(/music)");
});

test("never another site's: a shortener, a look-alike name or a shared suffix gives none", () => {
  setSiteIcons([
    { host: "youtube.com", address: YT },
    { host: "co.uk", address: "/never" },
    { host: "github.io", address: "/never" },
  ]);
  expect(siteIconStyle("https://bit.ly/abc")).toBeUndefined();
  expect(siteIconStyle("https://notyoutube.com/x")).toBeUndefined();
  expect(siteIconStyle("https://youtube.com.example.org/x")).toBeUndefined();
  expect(siteIconStyle("https://bbc.co.uk/news")).toBeUndefined();
  expect(siteIconStyle("https://someone.github.io/x")).toBeUndefined();
  expect(siteIconStyle("not an address")).toBeUndefined();
  expect(siteIconStyle("http://10.0.2.1/x")).toBeUndefined();
  expect(siteIconStyle("http://[::1]:4747/x")).toBeUndefined();
  expect(siteIconStyle("http://constructor/x")).toBeUndefined();
});

test("a country's own sites and a name with its final dot", () => {
  setSiteIcons([
    { host: "youtube.com", address: YT },
    { host: "amazon.co.jp", address: "/amazon" },
    { host: "bbc.co.uk", address: "/bbc" },
  ]);
  expect(siteIconStyle("https://www.amazon.co.jp/x")).toBe("--link-icon:url(/amazon)");
  expect(siteIconStyle("https://news.bbc.co.uk/x")).toBe("--link-icon:url(/bbc)");
  expect(siteIconStyle("https://other.co.uk/x")).toBeUndefined();
  expect(siteIconStyle("https://youtube.com./x")).toBe(`--link-icon:url(${YT})`);
});
