// The reader's model files and their sums, apart from loadModels: a worker that only names them
// (the capture checker, through launch.ts) must not import the module that loads onnxruntime-node.
export const MODEL_FILES = {
  det: "ppocrv5-mobile-det.onnx",
  cls: "ppocrv5-cls.onnx",
  rec: "ppocrv5-mobile-rec.onnx",
  dict: "ppocrv5_dict.txt",
} as const;

/** Each file's SHA-256, as converted once (the plan's item 6): a file that differs is not read. */
export const MODEL_SUMS: Record<(typeof MODEL_FILES)[keyof typeof MODEL_FILES], string> = {
  "ppocrv5-mobile-det.onnx": "d7fe3ea74652890722c0f4d02458b7261d9f5ae6c92904d05707c9eb155c7924",
  "ppocrv5-cls.onnx": "f4bb53707100c5f3d59ba834eb05bb400369f20aed35d4b26807b1bfadd2a70e",
  "ppocrv5-mobile-rec.onnx": "bf66820f48fa99f779974c4df78e5274a9d8e0458c4137e8c5357e40e2c3faf2",
  "ppocrv5_dict.txt": "1ea29636956177e400af712d9782e7693f3fb25f98617bed10479d2965a836fd",
};
