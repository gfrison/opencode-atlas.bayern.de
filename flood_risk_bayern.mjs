import zlib from "node:zlib";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const WMS_WASSERSENSIBLE =
  "https://www.lfu.bayern.de/gdi/wms/wasser/wassersensible_bereiche";
const WMS_OBERFLAECHENABFLUSS =
  "https://www.lfu.bayern.de/gdi/wms/wasser/oberflaechenabfluss";
const PHOTON_URL = "https://photon.komoot.io/api/";
const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const USER_AGENT = "BayernFloodRiskChecker/1.0 (https://example.org; dev@example.org)";
const DEFAULT_ADDRESS = "Lena-Christ-Straße 14, 82291 Mammendorf";

function log(msg) {
  console.log(msg);
}

async function geocodePhoton(address) {
  const url = new URL(PHOTON_URL);
  url.searchParams.set("q", address);
  url.searchParams.set("limit", "1");
  url.searchParams.set("lang", "de");

  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Photon HTTP ${res.status}`);

  const data = await res.json();
  const coords = data?.features?.[0]?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;

  return { lat: Number(coords[1]), lon: Number(coords[0]) };
}

async function geocodeNominatim(address) {
  const url = new URL(NOMINATIM_URL);
  url.searchParams.set("q", address);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("countrycodes", "de");

  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Referer: "https://example.org",
      Accept: "application/json",
    },
  });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);

  const data = await res.json();
  if (!Array.isArray(data) || data.length === 0) return null;

  return { lat: Number(data[0].lat), lon: Number(data[0].lon) };
}

export async function geocodeAddress(address) {
  for (const [name, fn] of [
    ["Photon", geocodePhoton],
    ["Nominatim", geocodeNominatim],
  ]) {
    try {
      const coords = await fn(address);
      if (coords && !Number.isNaN(coords.lat) && !Number.isNaN(coords.lon)) {
        return coords;
      }
    } catch (err) {
      log(`[debug] ${name} geocoding failed: ${err.message}`);
    }
  }
  throw new Error(`Could not geocode address: ${address}`);
}

export function latLonToEpsg3857(lat, lon) {
  const originShift = (2 * Math.PI * 6378137.0) / 2.0;
  const x = (lon * originShift) / 180.0;
  let y = Math.log(Math.tan(((90.0 + lat) * Math.PI) / 360.0)) / (Math.PI / 180.0);
  y = (y * originShift) / 180.0;
  return { x, y };
}

export async function fetchWmsCapabilitiesLayers(wmsUrl) {
  const url = new URL(wmsUrl);
  url.searchParams.set("SERVICE", "WMS");
  url.searchParams.set("VERSION", "1.3.0");
  url.searchParams.set("REQUEST", "GetCapabilities");

  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`GetCapabilities HTTP ${res.status}`);

  const xml = await res.text();
  // Match <Name>...</Name> inside <Layer> elements without external XML parsers
  const layerNameRegex = /<(?:\w+:)?Layer\b[^>]*>[\s\S]*?<(?:\w+:)?Name\b[^>]*>([^<]+)<\/(?:\w+:)?Name>/gi;
  const layers = [];
  let match;
  while ((match = layerNameRegex.exec(xml)) !== null) {
    const name = match[1].trim();
    if (name && !layers.includes(name)) {
      layers.push(name);
    }
  }
  return layers;
}

/**
 * Minimal RGBA PNG parser for transparent WMS GetMap responses.
 * Returns { width, height, getAlpha(x, y) }.
 */
function parsePngRgba(buffer) {
  const signature = "89504e470d0a1a0a";
  if (buffer.subarray(0, 8).toString("hex") !== signature) {
    throw new Error("Response is not a valid PNG");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: colorType=${colorType}, bitDepth=${bitDepth}`);
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const recon = Buffer.alloc(height * stride);

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  let srcIdx = 0;
  for (let y = 0; y < height; y++) {
    const filterType = raw[srcIdx++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;

    for (let i = 0; i < stride; i++) {
      const xByte = raw[srcIdx++];
      const a = i >= channels ? recon[rowStart + i - channels] : 0;
      const b = y > 0 ? recon[prevStart + i] : 0;
      const c = y > 0 && i >= channels ? recon[prevStart + i - channels] : 0;

      let val = xByte;
      if (filterType === 1) val = (xByte + a) & 0xff;
      else if (filterType === 2) val = (xByte + b) & 0xff;
      else if (filterType === 3) val = (xByte + Math.floor((a + b) / 2)) & 0xff;
      else if (filterType === 4) val = (xByte + paeth(a, b, c)) & 0xff;

      recon[rowStart + i] = val;
    }
  }

  return {
    width,
    height,
    getAlpha(x, y) {
      if (channels < 4) return 255;
      return recon[y * stride + x * channels + 3];
    },
  };
}

export async function fetchTransparentWmsPatch(
  wmsUrl,
  layerName,
  lat,
  lon,
  radiusMeters = 150.0,
  sizePx = 101
) {
  const { x: cx, y: cy } = latLonToEpsg3857(lat, lon);
  const bbox = `${cx - radiusMeters},${cy - radiusMeters},${cx + radiusMeters},${cy + radiusMeters}`;

  const url = new URL(wmsUrl);
  url.searchParams.set("SERVICE", "WMS");
  url.searchParams.set("VERSION", "1.3.0");
  url.searchParams.set("REQUEST", "GetMap");
  url.searchParams.set("LAYERS", layerName);
  url.searchParams.set("STYLES", "");
  url.searchParams.set("CRS", "EPSG:3857");
  url.searchParams.set("BBOX", bbox);
  url.searchParams.set("WIDTH", String(sizePx));
  url.searchParams.set("HEIGHT", String(sizePx));
  url.searchParams.set("FORMAT", "image/png");
  url.searchParams.set("TRANSPARENT", "TRUE");

  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  const contentType = res.headers.get("content-type") || "";
  const buf = Buffer.from(await res.arrayBuffer());

  if (!res.ok || !contentType.toLowerCase().includes("image")) {
    throw new Error(
      `WMS GetMap failed (${res.status}, ${contentType}): ${buf.subarray(0, 300).toString("utf8")}`
    );
  }

  return parsePngRgba(buf);
}

export function computeOverlayCoverage(png) {
  const cx = Math.floor(png.width / 2);
  const cy = Math.floor(png.height / 2);
  const centerHit = png.getAlpha(cx, cy) > 20;

  let active = 0;
  const total = png.width * png.height;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      if (png.getAlpha(x, y) > 20) active++;
    }
  }

  return { centerHit, ratio: total > 0 ? active / total : 0 };
}

export async function assessWaterRisk(address) {
  log(`Geocoding: ${address}`);
  const { lat, lon } = await geocodeAddress(address);
  log(`Coordinates: lat=${lat}, lon=${lon}`);

  log("Fetching Wassersensible Bereiche capabilities...");
  const wsLayers = await fetchWmsCapabilitiesLayers(WMS_WASSERSENSIBLE);
  if (wsLayers.length === 0) {
    throw new Error("No layers found in Wassersensible Bereiche WMS capabilities.");
  }
  const wsLayer = wsLayers[0];
  log(`Using layer: ${wsLayer}`);

  const wsPng = await fetchTransparentWmsPatch(
    WMS_WASSERSENSIBLE,
    wsLayer,
    lat,
    lon,
    150.0,
    101
  );
  const wsCoverage = computeOverlayCoverage(wsPng);
  const wsComponent = wsCoverage.centerHit ? 1.0 : Math.min(1.0, wsCoverage.ratio * 2.5);

  let runoffComponent = 0.0;
  let runoffCenter = false;
  try {
    log("Fetching Oberflächenabfluss capabilities...");
    const roLayers = await fetchWmsCapabilitiesLayers(WMS_OBERFLAECHENABFLUSS);
    if (roLayers.length > 0) {
      const roPng = await fetchTransparentWmsPatch(
        WMS_OBERFLAECHENABFLUSS,
        roLayers[0],
        lat,
        lon,
        150.0,
        101
      );
      const roCoverage = computeOverlayCoverage(roPng);
      runoffCenter = roCoverage.centerHit;
      runoffComponent = roCoverage.centerHit ? 1.0 : Math.min(1.0, roCoverage.ratio * 2.5);
    }
  } catch (err) {
    log(`[debug] Oberflächenabfluss check skipped: ${err.message}`);
  }

  const score = Number(
    Math.min(1.0, 0.7 * wsComponent + 0.3 * runoffComponent).toFixed(3)
  );

  return {
    address,
    lat,
    lon,
    wassersensibler_bereich_layer: wsLayer,
    in_wassersensibler_bereich: wsCoverage.centerHit,
    wassersensibler_bereich_coverage: Number(wsCoverage.ratio.toFixed(4)),
    in_oberflaechenabfluss: runoffCenter,
    risk_score: score,
  };
}

async function promptForAddress() {
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(`Enter address [${DEFAULT_ADDRESS}]: `);
    return answer.trim() || DEFAULT_ADDRESS;
  } finally {
    rl.close();
  }
}

// Run as CLI script when executed directly
const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));

if (isMain) {
  const cliAddress = process.argv[2]?.trim();
  const address = cliAddress || (await promptForAddress());
  try {
    const result = await assessWaterRisk(address);
    log("--- Result ---");
    for (const [k, v] of Object.entries(result)) {
      log(`${k}: ${v}`);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
