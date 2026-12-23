// A probe for test/clock-shift.test.ts: with the pages' shift loaded (as test/setup.ts loads it),
// a browser's page reports its own Date, time zone offset and instanceof.
await import("./clock-shift-pages.ts");
const { chromium } = await import("playwright");
const browser = await chromium.launch();
try {
  // browser.newPage and a context's page: each shifted once, as Node is (Node's time first).
  const pages = [await browser.newPage(), await (await browser.newContext()).newPage()];
  for (const page of pages) {
    await page.setContent("<p>probe</p>");
    console.log(
      `${new Date().toISOString()} ${await page.evaluate(
        () =>
          `${new Date().toISOString()} ${new Date().getTimezoneOffset()} ${new Date() instanceof Date} ${Date.name}`,
      )}`,
    );
  }
} finally {
  await browser.close();
}
