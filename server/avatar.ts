import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PNG } from "pngjs";
import { parseAvatar } from "../shared/avatar.ts";

async function webpDecoder(directory: () => Promise<string>) {
  const resolve = createRequire(join(await directory(), "package.json")).resolve;
  const binary = await readFile(resolve("@jsquash/webp/codec/dec/webp_dec.wasm"));
  const { default: decode, init } = await import("@jsquash/webp/decode.js");
  await init({ wasmBinary: Uint8Array.from(binary).buffer });
  return decode;
}

let decoder: ReturnType<typeof webpDecoder> | undefined;

async function decodeWebp(bytes: Buffer, directory: () => Promise<string>) {
  decoder ??= webpDecoder(directory).catch((error) => {
    decoder = undefined;
    throw error;
  });
  const decode = await decoder;
  return decode(Uint8Array.from(bytes).buffer);
}

export async function validateAvatar(json: string, directory: () => Promise<string>) {
  const { layers } = parseAvatar(json);
  for (const [name, url] of Object.entries(layers)) {
    const bytes = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    const image = url.startsWith("data:image/png;") ? PNG.sync.read(bytes)
      : await decodeWebp(bytes, directory);
    if (name === "face" || name === "flat") {
      let visible = false;
      for (let i = 3; i < image.data.length && !visible; i += 4) visible = image.data[i] > 0;
      if (!visible) throw new Error("avatarInvalid");
    }
  }
}
