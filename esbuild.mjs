import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import * as esbuild from "esbuild";

mkdirSync("dist", { recursive: true });
mkdirSync("icons", { recursive: true });

await esbuild.build({
  entryPoints: {
    worker: "src/worker/index.ts",
    content: "src/content/index.ts",
    panel: "src/panel/panel.ts",
    diagnostics: "src/diagnostics/index.ts",
    "chatgpt-page": "src/page/chatgpt-submit.ts",
  },
  bundle: true,
  outdir: "dist",
  format: "iife",
  target: "chrome120",
  sourcemap: !process.argv.includes("--release"),
  logLevel: "info",
});

copyFileSync("src/panel/panel.html", "dist/panel.html");
copyFileSync("src/panel/panel.css", "dist/panel.css");
copyFileSync("src/diagnostics/diagnostics.html", "dist/diagnostics.html");

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, c]);
}

function solidPng(size, r, g, b) {
  const stride = size * 3 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * stride + 1 + x * 3;
      const cx = x - size / 2;
      const cy = y - size / 2;
      const on = Math.abs(cx) + Math.abs(cy) < size * 0.38;
      raw[i] = on ? 255 : r;
      raw[i + 1] = on ? 255 : g;
      raw[i + 2] = on ? 255 : b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const size of [16, 48, 128]) {
  writeFileSync(`icons/icon${size}.png`, solidPng(size, 91, 77, 255));
}
