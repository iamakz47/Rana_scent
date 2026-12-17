import "server-only";

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";

// Background cleanup, step 1 of 2: finds the product outline with IS-Net
// (DIS "isnet-general-use", Apache-2.0), a free open model that runs on the
// server's CPU (about 0.9 GB of memory and a few seconds per photo).
//
// The 179 MB model file is too large to ship inside a Vercel function, so
// it is downloaded once per server instance into temporary storage and
// verified against a pinned SHA-256 before use. CUTOUT_MODEL_PATH (a local
// file) or CUTOUT_MODEL_URL (a mirror) override the source.
const MODEL_URL = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx";
const MODEL_SHA256 = "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a";
const INPUT = 1024;

type Session = import("onnxruntime-node").InferenceSession;
let session: Promise<Session> | undefined;

async function sha256(file: string): Promise<string> {
  const { createReadStream } = await import("node:fs");
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function modelFile(): Promise<string> {
  const local = process.env.CUTOUT_MODEL_PATH;
  if (local) return local;
  const dir = path.join(tmpdir(), "rana-cutout");
  const file = path.join(dir, "isnet-general-use.onnx");
  const ok = await stat(file).then((s) => s.size > 0, () => false);
  if (ok) return file;
  await mkdir(dir, { recursive: true });
  const partial = `${file}.${process.pid}.part`;
  const res = await fetch(process.env.CUTOUT_MODEL_URL || MODEL_URL, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Model download failed (${res.status})`);
  const hash = createHash("sha256");
  const sink = createWriteStream(partial);
  const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>);
  body.on("data", (chunk: Buffer) => hash.update(chunk));
  await pipeline(body, sink);
  if (hash.digest("hex") !== MODEL_SHA256) {
    await rm(partial, { force: true });
    throw new Error("Model checksum mismatch");
  }
  await rename(partial, file);
  return file;
}

function loadSession(): Promise<Session> {
  session ??= (async () => {
    const ort = await import("onnxruntime-node");
    const file = await modelFile();
    if (process.env.CUTOUT_MODEL_PATH && (await sha256(file)) !== MODEL_SHA256) throw new Error("Model checksum mismatch");
    return ort.InferenceSession.create(file, {
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
      // Free activation memory between runs instead of keeping a growing
      // arena: the server has 2 GB in total.
      enableCpuMemArena: false,
      enableMemPattern: false,
    });
  })().catch((error) => {
    session = undefined; // retry on the next request
    throw error;
  });
  return session;
}

// Product probability (0–255) at the photo's size, from its RGB pixels.
export async function productProbability(rgb: Buffer, width: number, height: number): Promise<Uint8Array> {
  const ort = await import("onnxruntime-node");
  const model = await loadSession();
  const small = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .resize(INPUT, INPUT, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer();
  let max = 0;
  for (let i = 0; i < small.length; i++) if (small[i] > max) max = small[i];
  const scale = 1 / Math.max(max, 1);
  const plane = INPUT * INPUT;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) input[c * plane + i] = small[i * 3 + c] * scale - 0.5;
  }
  const outputs = await model.run({ [model.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, INPUT, INPUT]) });
  const pred = outputs[model.outputNames[0]].data as Float32Array;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < plane; i++) {
    if (pred[i] < lo) lo = pred[i];
    if (pred[i] > hi) hi = pred[i];
  }
  const span = Math.max(hi - lo, 1e-6);
  const prob = Buffer.alloc(plane);
  for (let i = 0; i < plane; i++) prob[i] = Math.floor(((pred[i] - lo) / span) * 255);
  const full = await sharp(prob, { raw: { width: INPUT, height: INPUT, channels: 1 } })
    .resize(width, height, { fit: "fill", kernel: "linear" })
    .extractChannel(0) // sharp otherwise widens a grey image to 3 channels
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (full.info.channels !== 1 || full.data.length !== width * height) throw new Error("Unexpected mask layout");
  return new Uint8Array(full.data.buffer, full.data.byteOffset, full.data.length);
}
