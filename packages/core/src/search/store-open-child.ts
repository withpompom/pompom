// A separate process that opens the index, for store-migrate.test.ts: two processes migrating one
// cache at once. It waits for the `go` file so both open together, then prints the schema.
import { existsSync } from "node:fs";
import { Vault } from "../vault/vault.ts";
import { SearchIndex } from "./store.ts";

const [root, cache, go] = process.argv.slice(2) as [string, string, string];
while (!existsSync(go)) await new Promise((r) => setTimeout(r, 5));
const index = new SearchIndex(new Vault(root), cache);
const v = index.db.prepare("select v from meta where k = 'schema'").get() as { v: string };
index.close();
process.stdout.write(`${v.v}\n`);
