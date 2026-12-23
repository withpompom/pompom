import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const sharp = createRequire(join(import.meta.dirname, "../../packages/core/package.json"))("sharp");
const site = join(import.meta.dirname, "../../site");

// Render the outlined artwork at 4× before reducing the fine lines to card size.
const jpg = await sharp(join(site, "share.svg"), { density: 288 })
  .resize(1200, 630)
  .removeAlpha()
  .jpeg({ quality: 95, chromaSubsampling: "4:4:4", progressive: false })
  .toBuffer();

writeFileSync(join(site, "public/share.jpg"), jpg);
const version = createHash("sha256").update(jpg).digest("hex").slice(0, 8);
console.log(`Use https://withpompom.com/share.jpg?v=${version} for og:image and twitter:image.`);
