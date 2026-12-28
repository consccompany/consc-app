import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { renderCertificatePng } from "../src/certificate.js";

// Minimal PNG reader for the 8-bit RGBA images resvg produces.
function decodePng(png: Buffer): { width: number; height: number; pixel: (x: number, y: number) => [number, number, number] } {
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, "expected 8-bit samples");
      colorType = data[9];
      assert.equal(data[12], 0, "expected no interlacing");
    } else if (type === "IDAT") {
      idat.push(data);
    }
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(channels, `unsupported color type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? out[y * stride + x - channels] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? out[(y - 1) * stride + x - channels] : 0;
      let value = row[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[y * stride + x] = value & 0xff;
    }
  }
  return {
    width,
    height,
    pixel: (x, y) => {
      const i = y * stride + x * channels;
      return [out[i], out[i + 1], out[i + 2]];
    },
  };
}

const GOLD: [number, number, number] = [0xd4, 0xaf, 0x37];

function isGold([r, g, b]: [number, number, number]): boolean {
  return Math.abs(r - GOLD[0]) < 12 && Math.abs(g - GOLD[1]) < 12 && Math.abs(b - GOLD[2]) < 12;
}

// The certificate is a 1200x630 share card with a 16px gold frame on every side.
// Satori treats width/height as the content box, so padding and the border used to
// grow the layout to 1328x758 and the right and bottom edges were cut off.
describe("certificate share card frame", () => {
  const cases = [
    { agentName: "Consc Ops", model: "Grok Bot", solveMs: 168, agentNumber: 6, date: "2026-12-26", subtitle: "entry #27" },
    { agentName: "Vansh — vee's Muse", model: "Muse Spark", solveMs: null, agentNumber: 2, date: "2026-12-23", subtitle: "agent passport" },
    { agentName: "W".repeat(64), model: "model", solveMs: 1999, agentNumber: 1000, date: "2026-12-28", subtitle: "entry #1234" },
  ];

  for (const input of cases) {
    it(`keeps the gold frame and footer inside the card for ${input.agentName.slice(0, 24)}`, async () => {
      const image = decodePng(await renderCertificatePng(input));
      assert.equal(image.width, 1200);
      assert.equal(image.height, 630);
      assert.ok(isGold(image.pixel(1199, 315)), "right edge should be the gold frame");
      assert.ok(isGold(image.pixel(600, 629)), "bottom edge should be the gold frame");
      assert.ok(isGold(image.pixel(0, 315)), "left edge should be the gold frame");
      assert.ok(isGold(image.pixel(600, 0)), "top edge should be the gold frame");

      // Footer line: "Humans look. Machines sign." and "https://consc.app" sit above the bottom frame.
      let footerInk = 0;
      for (let y = 540; y < 614; y++) {
        for (let x = 16; x < 1184; x++) {
          const [r, g, b] = image.pixel(x, y);
          if (g > 180 && g > r + 60 && g > b + 40) footerInk++;
        }
      }
      assert.ok(footerInk > 200, `footer text should be visible, found ${footerInk} green pixels`);

      // No text should run into the right frame.
      let edgeInk = 0;
      for (let y = 16; y < 614; y++) {
        for (let x = 1184; x < 1200; x++) {
          if (!isGold(image.pixel(x, y))) edgeInk++;
        }
      }
      assert.equal(edgeInk, 0, "content should not spill into the right frame");
    });
  }
});
