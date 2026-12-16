"use strict";

const byId = (id) => document.getElementById(id);
const manifest = window.NGEE_MAPS;
const mapSelect = byId("layer");
const viewSelect = byId("view");
const canvas = byId("map");
const context = canvas.getContext("2d");
const tooltip = byId("tooltip");
const marker = byId("marker");
const status = byId("status");
const cache = new Map();
const noData = -32768;
window.NGEE_BUNDLES = Object.create(null);

let current;
let viewIndex = -1;
let preferredView;
let crop;
let pin;
let keyboardCursor;
let generation = 0;

const radians = Math.PI / 180;
const flattening = 1 / 298.257222101;
const e2 = flattening * (2 - flattening);
const e = Math.sqrt(e2);
const radius = 6378137;
const authalicQ = (latitude) => {
  const sin = Math.sin(latitude);
  return (1 - e2) * (sin / (1 - e2 * sin ** 2) + Math.atanh(e * sin) / e);
};
const mSquared = (latitude) => Math.cos(latitude) ** 2 / (1 - e2 * Math.sin(latitude) ** 2);
const q1 = authalicQ(55 * radians);
const q2 = authalicQ(65 * radians);
const n = (mSquared(55 * radians) - mSquared(65 * radians)) / (q2 - q1);
const c = mSquared(55 * radians) + n * q1;
const rhoOrigin = radius * Math.sqrt(c - n * authalicQ(50 * radians)) / n;

// Alaska Albers (EPSG:3338) to NAD83 longitude and latitude.
function lonLat(x, y) {
  const rho = Math.hypot(x, rhoOrigin - y);
  const q = (c - (rho * n / radius) ** 2) / n;
  let latitude = Math.asin(Math.max(-1, Math.min(1, q / 2)));
  for (let i = 0; i < 8; i += 1) {
    const factor = 1 - e2 * Math.sin(latitude) ** 2;
    const derivative = 2 * (1 - e2) * Math.cos(latitude) / factor ** 2;
    const change = (authalicQ(latitude) - q) / derivative;
    latitude -= change;
    if (Math.abs(change) < 1e-12) break;
  }
  const longitude = -154 + Math.atan2(x, rhoOrigin - y) / (n * radians);
  return [((longitude + 540) % 360) - 180, latitude / radians];
}

function coordinates(location) {
  const [lon, lat] = lonLat(location.x, location.y);
  return [
    Math.abs(lat).toFixed(4) + "° " + (lat < 0 ? "S" : "N"),
    Math.abs(lon).toFixed(4) + "° " + (lon < 0 ? "W" : "E"),
  ].join(", ");
}

function readBundle(key) {
  if (!key) return Promise.resolve(null);
  if (cache.has(key)) {
    const data = cache.get(key);
    cache.delete(key);
    cache.set(key, data);
    return data;
  }
  const data = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "hover-data/" + encodeURIComponent(key) + ".js";
    script.onload = () => {
      resolve(window.NGEE_BUNDLES[key]);
      delete window.NGEE_BUNDLES[key];
      script.remove();
    };
    script.onerror = () => {
      reject(new Error("Could not load " + script.src));
      script.remove();
    };
    document.head.append(script);
  }).then((blocks) => Promise.all(blocks.map(async (block) => {
    const bytes = Uint8Array.from(atob(block), (character) => character.charCodeAt(0));
    const unpacked = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Int16Array(await new Response(unpacked).arrayBuffer());
  })));
  cache.set(key, data);
  if (cache.size > 3) cache.delete(cache.keys().next().value);
  data.catch(() => { if (cache.get(key) === data) cache.delete(key); });
  return data;
}

function imageFromFile(file) {
  const image = new Image();
  image.src = encodeURIComponent(file);
  return image.decode().then(() => image);
}

function toPixel(panel, x, y) {
  const [left, top, right, bottom] = panel.rect;
  const [xmin, xmax, ymin, ymax] = panel.extent;
  return [
    left + (x - xmin) * (right - left) / (xmax - xmin),
    top + (ymax - y) * (bottom - top) / (ymax - ymin),
  ];
}

function toLocation(px, py) {
  if (!current) return null;
  for (const panel of current.map.panels) {
    const [left, top, right, bottom] = panel.rect;
    if (px < left || px >= right || py < top || py >= bottom) continue;
    const [xmin, xmax, ymin, ymax] = panel.extent;
    return {
      x: xmin + (px - left) * (xmax - xmin) / (right - left),
      y: ymax - (py - top) * (ymax - ymin) / (bottom - top),
      panel,
    };
  }
  return null;
}

function findPanel(location) {
  if (!current) return null;
  const visible = viewIndex < 0 ? current.map.panels : [current.map.panels[viewIndex]];
  const ordered = [...visible].sort((a, b) => Number(b.id === location.panel.id) - Number(a.id === location.panel.id));
  return ordered.find(({extent: [xmin, xmax, ymin, ymax]}) =>
    location.x >= xmin && location.x < xmax && location.y > ymin && location.y <= ymax);
}

function ringContains(ring, x, y) {
  let inside = false;
  let [prevX, prevY] = ring[ring.length - 1];
  for (const [nextX, nextY] of ring) {
    if ((nextY > y) !== (prevY > y) && x < (prevX - nextX) * (y - nextY) / (prevY - nextY) + nextX) {
      inside = !inside;
    }
    prevX = nextX;
    prevY = nextY;
  }
  return inside;
}

function atPriorityFeature(location, panel) {
  const {x, y} = location;
  const [centerX, centerY] = toPixel(panel, x, y);
  const scale = canvas.clientWidth / canvas.width;
  let nearest;
  let distance = 9;
  for (const feature of manifest.features) {
    if (feature.shape) continue;
    const [px, py] = toPixel(panel, ...feature.xy);
    const [left, top, right, bottom] = panel.rect;
    if (px < left || px >= right || py < top || py >= bottom) continue;
    const candidate = Math.hypot(centerX - px, centerY - py) * scale;
    if (candidate < distance) {
      distance = candidate;
      nearest = feature;
    }
  }
  if (nearest) return nearest;
  return manifest.features.find((feature) => {
    if (!feature.bounds) return false;
    const [left, bottom, right, top] = feature.bounds;
    if (x < left || x > right || y < bottom || y > top) return false;
    const polygons = feature.geometry === "Polygon" ? [feature.shape] : feature.shape;
    return polygons.some(([outer, ...holes]) =>
      ringContains(outer, x, y) && !holes.some((hole) => ringContains(hole, x, y)));
  });
}

function windDetails(data, index, fields) {
  const sectors = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const read = (field) => data[fields[field]][index];
  const percent = (value) => (value / 10).toFixed(1) + "%";
  const top = read("direction");
  const calm = read("calm");
  const details = [];
  if (top !== noData) {
    const from = (sector) => sectors[sector] + " (" + sector * 45 + "°)";
    const runner = read("runner");
    details.push("Most frequent from " + from(top) + " · " + percent(read("frequency")) + " of non-calm samples");
    details.push("Next from " + from(runner) + " · " + percent(read("runner_frequency")));
    if (read("strong") === 0) details.push("Mixed directions · map arrow omitted");
  }
  if (calm !== noData) details.push("Calm (<0.5 m/s) · " + percent(calm));
  return details;
}

function metricValue(value, decimals, unit) {
  const number = value.toLocaleString("en-US", {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  });
  const suffix = unit ? (["%", "°"].includes(unit) ? unit : " " + unit) : "";
  return number + suffix;
}

function extraMetrics(data, index, metrics = []) {
  return metrics.flatMap(({part, title, unit, decimals}) => {
    const raw = data[part][index];
    return raw === noData ? [] : [title + " · " + metricValue(raw / 10 ** decimals, decimals, unit)];
  });
}

function dateFromDayOfYear(value) {
  const date = new Date(Date.UTC(2001, 0, Math.round(value)));
  return date.toLocaleDateString("en-US", {timeZone: "UTC", month: "short", day: "numeric"});
}

function atFieldObservation(location, panel) {
  const [x, y] = toPixel(panel, location.x, location.y);
  const scale = canvas.clientWidth / canvas.width;
  let closest;
  let limit = 7;
  for (const point of panel.observations || []) {
    const [px, py] = toPixel(panel, ...point.xy);
    const distance = scale * Math.hypot(px - x, py - y);
    if (distance < limit) {
      limit = distance;
      closest = point;
    }
  }
  return closest;
}

function renderSources(layer) {
  const source = byId("source");
  source.replaceChildren(document.createTextNode(layer.note));
  for (const {label, url} of layer.citations || []) {
    const link = document.createElement("a");
    link.href = url;
    link.textContent = label;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    source.append(" · ", link);
  }
}

function valueAt(location, panel) {
  if (!panel) return ["Outside this map view"];
  const {map, data} = current;
  const layer = manifest.layers[map.layer];
  if (map.layer === "priority") {
    const feature = atPriorityFeature(location, panel);
    if (!feature) return ["Hover a marked site or watershed"];
    const lines = [feature.name, feature.kind];
    if (feature.rank) lines[1] += " · Rank " + feature.rank + " · " + feature.gain.toFixed(2) + "% statewide gain";
    if (feature.pair) lines.push(feature.pair[0] + " · " + feature.pair[1].toFixed(2) + "% gain");
    return lines;
  }

  const {extent: [xmin, xmax, ymin, ymax], shape: [rows, cols], part} = panel.grid;
  const point = layer.fieldObservation ? atFieldObservation(location, panel) : undefined;
  const [x, y] = point?.xy || [location.x, location.y];
  const column = Math.floor((x - xmin) / (xmax - xmin) * cols);
  const row = Math.floor((ymax - y) / (ymax - ymin) * rows);
  const index = row * cols + column;
  const raw = column >= 0 && column < cols && row >= 0 && row < rows ? data[part][index] : noData;
  if (point) {
    const field = layer.fieldObservation;
    const dates = point.start === point.end ? point.start : point.start + " to " + point.end;
    const samples = point.records.toLocaleString() + " records · " + point.days +
      (point.days === 1 ? " sampling day" : " sampling days") + " · " + point.cell_km + " km bin";
    const background = raw === noData ? "No grid value" :
      metricValue(raw / 10 ** layer.decimals, layer.decimals, layer.unit);
    return [metricValue(point.value, field.decimals, field.unit), field.hover, dates + " · " + samples,
      field.baseline + " · " + background];
  }
  if (raw === noData) return [layer.missing || "No mapped value at this location", layer.title];
  const metrics = extraMetrics(data, index, panel.metrics);
  if (layer.special?.[raw]) return [layer.special[raw], layer.title, ...metrics];
  if (layer.classes) {
    const lines = [layer.classes[raw] || "No mapped class", layer.title, ...metrics];
    if (panel.share !== undefined) {
      const share = data[panel.share][index];
      if (share !== noData) lines.push("Largest share: " + (share / 10).toFixed(1) + "%");
    }
    return lines;
  }
  if (map.layer === "fire" && raw === 0) return ["No mapped burn, 2003–2025", layer.title];
  const value = raw / 10 ** layer.decimals;
  const formatted = layer.format === "dayOfYear" ? dateFromDayOfYear(value)
    : map.layer === "fire" ? String(raw) : metricValue(value, layer.decimals, layer.unit);
  const details = panel.wind ? windDetails(data, index, panel.wind) : [];
  return [formatted, layer.title, ...details, ...metrics];
}

function draw() {
  if (!current) return;
  const {map, image} = current;
  const [left, top, right, bottom] = viewIndex === -1
    ? [0, 0, ...map.size] : map.panels[viewIndex].rect;
  crop = {left, top, width: right - left, height: bottom - top};
  canvas.width = Math.round(crop.width);
  canvas.height = Math.round(crop.height);
  context.drawImage(image, left, top, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  keyboardCursor = undefined;
  tooltip.hidden = true;
  updatePin();
}

function updatePin() {
  byId("pinned").hidden = !pin;
  marker.hidden = true;
  if (!pin || !current) return;
  const panel = findPanel(pin);
  const previousText = valueAt(pin, panel);
  byId("pinned-value").textContent = [...previousText, coordinates(pin)].join(" · ");
  if (!panel) return;
  const [x, y] = toPixel(panel, pin.x, pin.y);
  marker.style.left = (x - crop.left) / crop.width * 100 + "%";
  marker.style.top = (y - crop.top) / crop.height * 100 + "%";
  marker.hidden = false;
}

async function selectMap() {
  const token = ++generation;
  const map = manifest.maps[Number(mapSelect.value)];
  current = undefined;
  marker.hidden = true;
  tooltip.hidden = true;
  if (pin) byId("pinned-value").textContent = "Loading value…";
  viewIndex = map.panels.findIndex(panel => panel.id === preferredView);
  viewSelect.replaceChildren(new Option("Full map", "-1"));
  map.panels.forEach((panel, index) => viewSelect.add(new Option(panel.name, index)));
  viewSelect.value = String(viewIndex);
  byId("original").href = encodeURIComponent(map.file);
  renderSources(manifest.layers[map.layer]);
  status.textContent = "Loading map…";
  try {
    const [image, data] = await Promise.all([imageFromFile(map.file), readBundle(map.bundle)]);
    if (token !== generation) return;
    if (map.size[0] !== image.naturalWidth || map.size[1] !== image.naturalHeight) {
      throw new Error("Figure dimensions differ from the geographic metadata.");
    }
    if (data) {
      for (const panel of map.panels) {
        const {part, shape: [rows, cols]} = panel.grid;
        if (data[part].length !== rows * cols ||
            (panel.share !== undefined && data[panel.share].length !== rows * cols) ||
            Object.values(panel.wind || {}).some(p => data[p]?.length !== rows * cols) ||
            (panel.metrics || []).some(({part}) => data[part]?.length !== rows * cols)) {
          throw new Error("Grid dimensions differ from the geographic metadata.");
        }
      }
    }
    current = {map, image, data};
    draw();
    status.textContent = "";
  } catch (error) {
    if (token !== generation) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (pin) byId("pinned-value").textContent = "Map values could not be loaded";
    status.textContent = "Could not load this map. Keep the viewer, PNGs, and hover-data folder together.";
    console.error(error);
  }
}

function pixelAtPointer(event) {
  const bounds = canvas.getBoundingClientRect();
  return [
    crop.left + (event.clientX - bounds.left) / bounds.width * crop.width,
    crop.top + (event.clientY - bounds.top) / bounds.height * crop.height,
  ];
}

function showTooltip(pixel) {
  const location = toLocation(...pixel);
  tooltip.hidden = !location;
  if (!location) return;
  const [headline, ...lines] = valueAt(location, location.panel);
  const title = document.createElement("strong");
  title.textContent = headline;
  tooltip.replaceChildren(title);
  for (const line of [...lines, coordinates(location)]) {
    const detail = document.createElement("small");
    detail.textContent = line;
    tooltip.append(detail);
  }
  const x = (pixel[0] - crop.left) / crop.width * canvas.clientWidth;
  const y = (pixel[1] - crop.top) / crop.height * canvas.clientHeight;
  const left = x + 12 + tooltip.offsetWidth <= canvas.clientWidth ? x + 12 : x - tooltip.offsetWidth - 12;
  const top = y + 14 + tooltip.offsetHeight <= canvas.clientHeight ? y + 14 : y - tooltip.offsetHeight - 12;
  tooltip.style.left = Math.max(3, left) + "px";
  tooltip.style.top = Math.max(3, top) + "px";
}

function pinAt(pixel) {
  const location = toLocation(...pixel);
  if (location) {
    pin = location;
    updatePin();
  }
}

function clearPin() {
  pin = undefined;
  tooltip.hidden = true;
  updatePin();
}

if (!manifest) {
  status.textContent = "Map files could not be found. Keep the viewer, PNGs, and hover-data folder together.";
} else {
  manifest.maps.forEach((map, index) => mapSelect.add(new Option(map.title, index)));
  mapSelect.addEventListener("change", selectMap);
  viewSelect.addEventListener("change", () => {
    viewIndex = Number(viewSelect.value);
    preferredView = current?.map.panels[viewIndex]?.id;
    draw();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (current && event.pointerType !== "touch") showTooltip(pixelAtPointer(event));
  });
  canvas.addEventListener("pointerleave", () => { tooltip.hidden = true; });
  canvas.addEventListener("click", (event) => {
    if (current) pinAt(pixelAtPointer(event));
  });
  byId("clear-pin").addEventListener("click", clearPin);
  canvas.addEventListener("blur", () => { tooltip.hidden = true; });
  canvas.addEventListener("keydown", (event) => {
    if (!current) return;
    if (event.key === "Escape") { clearPin(); return; }
    const directions = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
    if (!(event.key in directions) && event.key !== "Enter") return;
    event.preventDefault();
    const panel = current.map.panels[Math.max(0, viewIndex)];
    const [left, top, right, bottom] = panel.rect;
    keyboardCursor ??= [(left + right) / 2, (top + bottom) / 2];
    if (event.key === "Enter") { pinAt(keyboardCursor); return; }
    const [dx, dy] = directions[event.key];
    const step = (event.shiftKey ? 40 : 10) * crop.width / canvas.clientWidth;
    keyboardCursor = [
      Math.max(left + 1, Math.min(right - 1, keyboardCursor[0] + dx * step)),
      Math.max(top + 1, Math.min(bottom - 1, keyboardCursor[1] + dy * step)),
    ];
    showTooltip(keyboardCursor);
  });
  selectMap();
}
