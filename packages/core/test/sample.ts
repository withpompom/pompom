import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sampleSource, sampleVault } from "../../../test/sample-vault.ts";

export const SAMPLE_VAULT = sampleVault();
export const SAMPLE_SOURCE = sampleSource;

export interface ExpectedLink {
  raw: string;
  target: string | null;
  status: "ok" | "broken" | "blocked";
  embed?: boolean;
}

export interface Expectations {
  notes: Record<string, { phrase: string; typo?: string; links: ExpectedLink[] }>;
  excluded: string[];
  tags: Record<string, { include: string[]; exclude: string[] }>;
}

export const expectations: Expectations = JSON.parse(
  readFileSync(join(sampleSource, "../sample-vault.expectations.json"), "utf8"),
);
