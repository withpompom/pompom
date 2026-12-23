// Model providers (step 15). The transport is the only code here that reaches the network; core's
// `callModel` is the only caller, through the boundary.
export { anthropicTransport } from "./anthropic.ts";
export {
  DIM,
  loadEmbedder,
  type ModelFiles,
  READER,
  READER_WEB,
  readerFor,
  stopModelRuns,
} from "./embed.ts";
