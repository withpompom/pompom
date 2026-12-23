// The Linux and Windows reader's engine (docs/picture-reader-plan.md, section 3, step 2): the
// pipeline with its models, loaded on the first picture or a warm status, so a status alone stays
// cheap, and a cancel asked again once they have loaded (the first load is the longest step).
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { physicalCores, readerThreads } from "./cores.ts";
import { loadModels } from "./models.ts";
import { type Models, readBytes, Stopped } from "./pipeline.ts";
import { type Engine, ModelsNotLoaded } from "./serve.ts";

/** The pipeline with its models, loaded once when first wanted. */
export function paddleEngine(
  dir: string,
  /** For tests: the pipeline and the models' load, in place of the real ones. */
  o: { run?: typeof readBytes; loaded?: () => Promise<Models> } = {},
): Engine {
  const kit = { createCanvas, loadImage };
  const run = o.run ?? readBytes;
  // One thing at a time on the models: a session cannot run twice at once, and a capture's warm
  // status and its picture arrive together (found end to end on Linux, 8 November 2026).
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
    const mine = turn.then(f, f);
    turn = mine.catch(() => {});
    return mine;
  };
  let models: Promise<Models> | undefined;
  const load = () => {
    models ??= (o.loaded ? o.loaded() : loadModels(dir, readerThreads(physicalCores()))).catch(
      () => {
        // A failed load is tried again next time, not remembered.
        models = undefined;
        throw new ModelsNotLoaded();
      },
    );
    return models;
  };
  return {
    read: (bytes, stop) =>
      inTurn(async () => {
        const m = await load();
        if (stop()) throw new Stopped();
        return run(bytes, m, kit, undefined, stop);
      }),
    warm: () =>
      inTurn(async () => {
        const m = await load();
        // The first run of each model costs more than the next; a small blank picture is enough.
        const g = createCanvas(64, 32).getContext("2d");
        g.fillStyle = "#fff";
        g.fillRect(0, 0, 64, 32);
        await run(g.canvas.toBuffer("image/png"), m, kit);
      }),
  };
}
