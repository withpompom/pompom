import { constants } from "node:buffer";

/** The largest single attachment read into memory. */
export const ENTRY_LIMIT = Math.min(2 * 1024 ** 3, constants.MAX_LENGTH);

// Per-note parsing limits bound memory; converted export bytes are spooled to disk.
export const LIMITS = {
  files: 200_000,
  bytes: 20 * 1024 ** 3,
  depth: 64,
  input: 64 * 1024 ** 2,
  note: 16 * 1024 ** 2,
  part: 8 * 1024 ** 2,
  attachment: ENTRY_LIMIT,
  resource: 20 * 1024 ** 2,
  nodes: 100_000,
  metadata: 10_000,
  pictures: 500,
  pictureBytes: 64 * 1024 ** 2,
  picturePixels: 25_000_000,
};
