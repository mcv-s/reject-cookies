importScripts("vendor/cactus.js");

const OUTPUT_BYTES = 2 * 1024 * 1024;
let model;

async function asset(filename) {
  const response = await fetch(`vendor/${filename}`);
  if (!response.ok) throw new Error(`Could not load ${filename}`);
  return response.arrayBuffer();
}

function lastError(engine) {
  return engine.UTF8ToString(engine._cactus_last_error()) || "Cactus engine error";
}

async function loadModel() {
  const [wasmBinary, archive] = await Promise.all([asset("cactus.wasm"), asset("mirage.cact")]);
  const engine = await createCactus({ wasmBinary });
  const pointer = engine._malloc(archive.byteLength);
  if (!pointer) throw new Error("Could not allocate Mirage weights");
  try {
    engine.HEAPU8.set(new Uint8Array(archive), pointer);
    if (engine._cactus_load(pointer, BigInt(archive.byteLength)) < 0) throw new Error(lastError(engine));
    if (!(engine._cactus_models() & 4)) throw new Error("Mirage vision model is missing");
  } finally {
    engine._free(pointer);
  }
  return engine;
}

function describe(engine, { rgb, width, height }) {
  const input = engine._malloc(rgb.byteLength);
  const output = engine._malloc(OUTPUT_BYTES);
  try {
    if (!input || !output) throw new Error("Could not allocate Mirage image buffers");
    engine.HEAPU8.set(rgb, input);
    const options = {
      sections: ["objects", "text"],
      fields: ["bbox", "score", "mask"],
      mask_format: "polygons",
      max_objects: 30,
      max_text_lines: 60
    };
    const status = engine.ccall(
      "cactus_describe", "number",
      ["number", "number", "number", "string", "string", "string", "number", "number"],
      [input, width, height, JSON.stringify(options), null, null, output, OUTPUT_BYTES]
    );
    if (status < 0) throw new Error(lastError(engine));
    const json = engine.UTF8ToString(output).replace(
      /"(?:\\.|[^"\\])*"|(-?nan|-?inf(?:inity)?)/gi,
      (match, invalidNumber) => invalidNumber ? "null" : match
    );
    return JSON.parse(json);
  } finally {
    if (input) engine._free(input);
    if (output) engine._free(output);
  }
}

self.onmessage = async ({ data }) => {
  try {
    model ??= loadModel().catch(error => {
      model = undefined;
      throw error;
    });
    self.postMessage(describe(await model, data));
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
