import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";

import {
  latLonToEpsg3857,
  computeOverlayCoverage,
  assessWaterRisk,
} from "../flood_risk_bayern.mjs";
import BayernWaterRiskPlugin from "../index.js";

/**
 * Helper to generate a valid 8-bit RGBA PNG buffer in memory
 * with a given alpha value at (targetX, targetY) and 0 elsewhere.
 */
function createTestRgbaPng(width, height, hitX = -1, hitY = -1, alpha = 255) {
  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  const channels = 4;
  const stride = width * channels;
  const raw = Buffer.alloc(height * (1 + stride), 0);

  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0; // filter type 0 (None)
    for (let x = 0; x < width; x++) {
      const pixelOffset = y * (1 + stride) + 1 + x * channels;
      raw[pixelOffset + 0] = 180; // R
      raw[pixelOffset + 1] = 140; // G
      raw[pixelOffset + 2] = 60;  // B
      raw[pixelOffset + 3] = x === hitX && y === hitY ? alpha : 0;
    }
  }

  const compressed = zlib.deflateSync(raw);

  const makeChunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    const combined = Buffer.concat([typeBuf, data]);
    crcBuf.writeUInt32BE(zlib.crc32(combined), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("latLonToEpsg3857 converts coordinates accurately", () => {
  const origin = latLonToEpsg3857(0, 0);
  assert.ok(Math.abs(origin.x) < 1e-6);
  assert.ok(Math.abs(origin.y) < 1e-6);

  // Mammendorf is around ~11.17°E, ~48.20°N -> positive X and positive Y in meters
  const mammendorf = latLonToEpsg3857(48.204, 11.172);
  assert.ok(mammendorf.x > 1_200_000 && mammendorf.x < 1_300_000);
  assert.ok(mammendorf.y > 6_100_000 && mammendorf.y < 6_200_000);
});

test("computeOverlayCoverage detects center hit and coverage ratio", async () => {
  // Re-use fetchTransparentWmsPatch indirectly via a mock fetch if needed,
  // or test coverage logic on a mock png object matching { width, height, getAlpha }.
  const transparentPng = {
    width: 11,
    height: 11,
    getAlpha: () => 0,
  };
  const emptyRes = computeOverlayCoverage(transparentPng);
  assert.equal(emptyRes.centerHit, false);
  assert.equal(emptyRes.ratio, 0);

  const centerHitPng = {
    width: 11,
    height: 11,
    getAlpha: (x, y) => (x === 5 && y === 5 ? 255 : 0),
  };
  const hitRes = computeOverlayCoverage(centerHitPng);
  assert.equal(hitRes.centerHit, true);
  assert.ok(Math.abs(hitRes.ratio - 1 / 121) < 1e-9);
});

test("OpenCode plugin registers bayern_water_risk tool with valid schema", async () => {
  const pluginOutput = await BayernWaterRiskPlugin();
  assert.ok(pluginOutput && typeof pluginOutput.tool === "object");
  assert.ok("bayern_water_risk" in pluginOutput.tool);

  const toolDef = pluginOutput.tool.bayern_water_risk;
  assert.equal(typeof toolDef.description, "string");
  assert.ok(toolDef.description.length > 10);
  assert.equal(typeof toolDef.execute, "function");
  assert.ok(toolDef.args && "address" in toolDef.args);
});

test("assessWaterRisk evaluates Mammendorf address within [0.0, 1.0]", async (t) => {
  const address = "Lena-Christ-Straße 14, 82291 Mammendorf";
  try {
    const result = await assessWaterRisk(address);
    assert.equal(result.address, address);
    assert.equal(typeof result.lat, "number");
    assert.equal(typeof result.lon, "number");
    assert.equal(typeof result.in_wassersensibler_bereich, "boolean");
    assert.ok(typeof result.risk_score === "number");
    assert.ok(result.risk_score >= 0.0 && result.risk_score <= 1.0);
  } catch (err) {
    // Allow offline/sandboxed CI environments to skip live external calls gracefully
    if (/ENOTFOUND|EAI_AGAIN|fetch failed|network/i.test(String(err.message))) {
      t.skip(`Skipping live network check: ${err.message}`);
    } else {
      throw err;
    }
  }
});
