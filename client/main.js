/**
 * Typhoons at Taiwan's Door - interactive slideshow, then free explore.
 *
 * Parameters live in `state`; triggers mutate `state` and call render().
 * The map is rebuilt only when the scene, the fit or a base layer changes;
 * playback redraws the storm layers alone so animation stays cheap.
 */

import {
  drawAnnotations,
  drawCornerAnnotations,
  resolveGeoAnnotations,
  resolveTrackAnnotations,
} from "./lib/annotate.js";
import { haversineKm } from "./lib/geo.js";
import {
  CATEGORIES,
  category,
  categoryColor,
  categoryLabel,
  compass,
  formatDay,
  formatTime,
  kmh,
  knots,
  RADII_SOURCE_LABEL,
} from "./lib/scale.js";
import { createStage, drawBase, TAIWAN_CENTER } from "./lib/stage.js";
import {
  drawDots,
  drawGlyph,
  drawLandfall,
  drawOverviewTracks,
  drawSwath,
  drawTrack,
  drawWindField,
} from "./lib/storm.js";

const d3 = window.d3;

const REGIONAL_FIT = [
  [114, 16],
  [130, 30],
];
const FRAME_MS = 110;
/** Radius that defines "this storm's business with Taiwan". */
const FOCUS_KM = 900;
/** Tighter radius for framing. Fitting the whole focus window shrinks the
 *  island to a speck; the track is free to run off the edge. */
const FIT_KM = 450;
const STORM_LAYERS = ["swath", "tracks", "windfield", "dots", "landfall", "glyph", "annotations"];

/** data-layer attribute in index.html to the parameter it toggles. */
const LAYER_KEYS = {
  windField: "showWindField",
  swath: "showSwath",
  allTracks: "showAllTracks",
  terrain: "showTerrain",
};

/** Narrative anchors. Ids resolve against storms.json at load. */
const HERO = "Morakot";
const COMPARE = ["Soudelor", "Hinnamnor"];

/** @type {{storms: object[], byName: Map, overview: object, basemap: object, terrain: object}} */
let DATA = null;
let stage = null;
let timer = null;

const state = {
  sceneIndex: 1,
  stormName: HERO,
  focusName: COMPARE[0],
  frame: 0,
  playing: false,
  showWindField: true,
  showSwath: true,
  showAllTracks: false,
  showTerrain: true,
  hoverPoint: null,
  /** Peak category hovered in the legend; null = nothing picked out. */
  legendCat: null,
  exploreUnlocked: false,
  hasReachedExplore: false,
};

const els = {
  viz: () => document.getElementById("viz"),
  stage: () => document.getElementById("story-stage"),
  sceneLabel: () => document.getElementById("scene-label"),
  sceneTitle: () => document.getElementById("scene-title"),
  sceneCopy: () => document.getElementById("scene-copy"),
  panel: () => document.getElementById("panel-content"),
  legend: () => document.getElementById("legend"),
  readout: () => document.getElementById("readout"),
  playback: () => document.getElementById("playback"),
  playBtn: () => document.getElementById("btn-play"),
  playIcon: () => document.getElementById("btn-play-icon"),
  playText: () => document.getElementById("btn-play-text"),
  scrub: () => document.getElementById("frame-scrub"),
  ticks: () => document.getElementById("frame-ticks"),
  frameLabel: () => document.getElementById("frame-label"),
  exploreBar: () => document.getElementById("explore-bar"),
  stormChips: () => document.getElementById("storm-chips"),
  hint: () => document.getElementById("interaction-hint"),
  dots: () => document.getElementById("scene-dots"),
  btnBack: () => document.getElementById("btn-back"),
  btnNext: () => document.getElementById("btn-next"),
  btnReset: () => document.getElementById("btn-reset"),
  tooltip: () => document.getElementById("tooltip"),
};

// ---------------------------------------------------------------------------
// scenes
// ---------------------------------------------------------------------------

const SCENES = [
  {
    id: 1,
    mode: "overview",
    title: "Taiwan sits in the doorway",
    copy:
      "Every tropical cyclone that came within 400 km of Taiwan since 1980. The grey tracks passed by; the coloured ones crossed the coast, shaded by the strongest they ever got. The island is a small target in a busy corridor, and only about a quarter of the traffic actually arrives.",
    hint: "Hover any track for its name. Hover TD–C5 in the legend to pick out that peak severity.",
    fit: REGIONAL_FIT,
    playback: false,
  },
  {
    id: 2,
    mode: "single",
    storm: HERO,
    title: "The weakest storm that mattered most",
    copy:
      "Morakot never became a major typhoon. It peaked at Category 1 and it was Category 1 when it came ashore at Hualien. Then it stopped — and became Taiwan's deadliest storm in decades. Watch the translation speed in the panel as it crosses the island: it falls to 3 knots, roughly walking pace, and the gale field simply parks on Taiwan.",
    hint: "Press Play, or drag the slider to move through the storm hour by hour.",
    playback: true,
  },
  {
    id: 3,
    mode: "compare",
    storms: COMPARE,
    title: "Two Category 5s, two different countries",
    copy:
      "Soudelor and Hinnamnor both peaked at Category 5 within four millibars of each other. Soudelor went through the island and held Taiwan inside gale-force winds for 45 hours. Hinnamnor turned north 262 km offshore and delivered none. The category was identical; the track was not.",
    hint: "Click either storm in the panel — its wind field and note appear at bottom right.",
    playback: false,
  },
  {
    id: 4,
    mode: "explore",
    title: "Every storm, on your terms",
    copy:
      "The eight storms below all came for Taiwan. Sorted by hours of gale-force contact they scramble the category ranking — and line up roughly with who actually hurt the island. Pick a storm, run it, and turn the layers on and off.",
    hint: "Choose a storm, scrub the timeline, hover any position for its full analysis.",
    playback: true,
  },
];

function currentScene() {
  return SCENES[state.sceneIndex - 1];
}

// ---------------------------------------------------------------------------
// data helpers
// ---------------------------------------------------------------------------

function storm(name) {
  return DATA.byName.get(name);
}

function activeStorm() {
  const scene = currentScene();
  if (scene.mode === "single") return storm(scene.storm);
  if (scene.mode === "explore") return storm(state.stormName);
  if (scene.mode === "compare") return storm(state.focusName);
  return null;
}

/** Index of the strongest analysis, the slowest crawl near Taiwan, and closest pass. */
function keyIndices(entry) {
  const track = entry.track;
  let peak = 0;
  let slowest = -1;
  let closest = 0;
  let closestKm = Infinity;

  track.forEach((point, i) => {
    if ((point.wind ?? -1) > (track[peak].wind ?? -1)) peak = i;

    const distance = haversineKm([point.lon, point.lat], TAIWAN_CENTER);
    if (distance < closestKm) {
      closestKm = distance;
      closest = i;
    }
    if (distance <= 350 && point.speed != null) {
      if (slowest < 0 || point.speed < track[slowest].speed) slowest = i;
    }
  });

  return { peak, slowest: slowest < 0 ? closest : slowest, closest };
}

/** Fit window around one or more storms, limited to their approach to Taiwan. */
function fitForStorms(entries, maxKm = FIT_KM) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;

  for (const entry of entries) {
    for (const point of entry.track) {
      if (haversineKm([point.lon, point.lat], TAIWAN_CENTER) > maxKm) continue;
      west = Math.min(west, point.lon);
      east = Math.max(east, point.lon);
      south = Math.min(south, point.lat);
      north = Math.max(north, point.lat);
    }
  }
  if (west === Infinity) return REGIONAL_FIT;

  // Always keep the island in frame even if the storm stayed well offshore.
  west = Math.min(west, 119.3) - 0.8;
  east = Math.max(east, 122.6) + 0.8;
  south = Math.min(south, 21.5) - 0.8;
  north = Math.max(north, 25.6) + 0.8;
  return [
    [west, south],
    [east, north],
  ];
}

function sceneFit() {
  const scene = currentScene();
  if (scene.mode === "overview") return REGIONAL_FIT;
  if (scene.mode === "compare") return fitForStorms(scene.storms.map(storm));
  const entry = activeStorm();
  return entry ? fitForStorms([entry]) : REGIONAL_FIT;
}

/**
 * Frames worth playing: the stretch where the storm is near Taiwan and still
 * being analysed.
 *
 * These tracks run for days either side of the island — Hinnamnor's ends at
 * 62 N — so playing the raw array would spend most of its time on an empty
 * map. The full path still draws as the faint dashed line, so nothing is
 * hidden; only the clock is bounded.
 */
function focusRange(entry) {
  if (!entry) return { start: 0, end: 0 };
  if (!entry._range) {
    const inside = [];
    entry.track.forEach((point, i) => {
      if (point.wind != null && haversineKm([point.lon, point.lat], TAIWAN_CENTER) <= FOCUS_KM) {
        inside.push(i);
      }
    });
    entry._range = inside.length
      ? { start: inside[0], end: inside[inside.length - 1] }
      : { start: 0, end: entry.track.length - 1 };
  }
  return entry._range;
}

/**
 * Where a scene opens: the last narrative beat rather than the end of the
 * track, so every annotation is showing and the wind field is over the island.
 */
function guidedFrame(entry) {
  if (!entry) return 0;
  const { slowest, closest } = keyIndices(entry);
  const { start, end } = focusRange(entry);
  const beat = Math.max(slowest, entry.landfall ? entry.landfall.index : closest);
  return Math.min(Math.max(beat, start), end);
}

function activePoint() {
  const entry = activeStorm();
  if (!entry) return null;
  return entry.track[Math.min(state.frame, entry.track.length - 1)] ?? null;
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Day marks for the scrubber: every 00:00 UTC inside the playable window.
 * Track points are 3-hourly, so these land every 24 hours.
 */
function dayTicks(entry) {
  if (!entry) return [];
  const { start, end } = focusRange(entry);
  if (end <= start) return [];

  const ticks = [];
  for (let i = start; i <= end; i++) {
    const date = new Date(entry.track[i].time);
    if (date.getUTCHours() !== 0) continue;
    ticks.push({
      pct: ((i - start) / (end - start)) * 100,
      label: `${date.getUTCDate()} ${MONTHS_SHORT[date.getUTCMonth()]}`,
    });
  }
  return ticks;
}

function renderDayTicks(entry) {
  const wrap = els.ticks();
  if (!wrap) return;

  const { start, end } = focusRange(entry);
  const key = `${entry?.name ?? ""}:${start}:${end}`;
  if (wrap.dataset.tickKey === key) return;
  wrap.dataset.tickKey = key;

  wrap.replaceChildren();
  for (const tick of dayTicks(entry)) {
    const mark = document.createElement("span");
    mark.className = "playback__tick";
    mark.style.left = `${tick.pct}%`;
    mark.innerHTML = `<span class="playback__tick-mark"></span><span class="playback__tick-label">${tick.label}</span>`;
    wrap.appendChild(mark);
  }
}

// ---------------------------------------------------------------------------
// annotations
// ---------------------------------------------------------------------------

/**
 * Text-box positions for scenes 2 and 3.
 *
 * Each box is tuned with two numbers only: dx and dy (screen pixels).
 * +dx moves right, +dy moves down.
 *
 * Scene 2 anchors are track points (leader line follows the storm).
 * Scene 3 anchor is the bottom-right map corner (no leader line).
 */
const BOX_POSITIONS = {
  scene2: {
    peak: { dx: -200, dy: -104 },
    landfall: { dx: 78, dy: 136 },
    slowest: { dx: -260, dy: -128 },
  },
  scene3: {
    compare: { dx: -100, dy: -10 },
  },
};

function heroAnnotations(entry) {
  const { peak, slowest } = keyIndices(entry);
  const landfallIndex = entry.landfall ? entry.landfall.index : slowest;
  const peakPoint = entry.track[peak];

  return [
    {
      anchorIndex: peak,
      title: `Peak: ${knots(peakPoint.wind)}`,
      note: `Category ${entry.peakCat} was as strong as Morakot ever got — weaker than every other storm in this story.`,
      ...BOX_POSITIONS.scene2.peak,
      wrap: 156,
    },
    {
      anchorIndex: landfallIndex,
      title: "Landfall, 7 August",
      note: `Comes ashore near Hualien at Category ${entry.landfall?.cat ?? entry.peakCat}. The wind was never the problem — the mountains wrung out the rain.`,
      ...BOX_POSITIONS.scene2.landfall,
      wrap: 156,
    },
    {
      anchorIndex: slowest,
      title: `Slows to ${entry.minSpeedKt} kt`,
      note: `${entry.exposureHours} hours inside the gale field — the longest here. More than 600 people died; Taiwan's worst storm in decades, from a Category 1.`,
      ...BOX_POSITIONS.scene2.slowest,
      wrap: 168,
    },
  ];
}

/** Bottom-right note for the selected compare storm only. */
function compareAnnotations(focusName) {
  if (!focusName) return [];

  const entry = storm(focusName);
  if (!entry) return [];

  const atTaiwan = entry.track[keyIndices(entry).closest];
  const note =
    focusName === COMPARE[0]
      ? `Peaked at ${categoryLabel(entry.peakCat)} (${knots(entry.peakWind)}) far out in the Pacific. Crossing Taiwan as ${categoryLabel(atTaiwan.cat)} — still major damage and several deaths.`
      : `Same lifetime peak — ${categoryLabel(entry.peakCat)} (${knots(entry.peakWind)}). Closest pass was ${categoryLabel(atTaiwan.cat)}, ${Math.round(entry.closestKm)} km offshore. Taiwan barely felt it.`;

  return [
    {
      title: `${entry.name}: ${entry.exposureHours} hours of gale contact`,
      note,
      ...BOX_POSITIONS.scene3.compare,
      wrap: 176,
    },
  ];
}

function overviewAnnotations() {
  const { count, hits } = DATA.overview;
  return [
    {
      // Anchored over the mainland so the callout sits left of Taiwan and
      // clear of the peak-severity legend in the top-right corner.
      at: [116.6, 26.4],
      title: `${count} storms since 1980`,
      note: "Every track that came within 400 km. The corridor east of Taiwan carries most of the traffic on toward Japan.",
      dx: -28,
      dy: -40,
      wrap: 168,
    },
    {
      at: [120.9, 23.7],
      title: `${hits} crossed the coast`,
      note: "Roughly one in four. Those are the storms the rest of this story is about.",
      dx: -232,
      dy: 158,
      wrap: 172,
    },
  ];
}

// ---------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------

function vizSize() {
  const node = els.viz();
  return {
    width: Math.max(node.clientWidth || 880, 360),
    height: Math.max(node.clientHeight || 520, 320),
  };
}

function rebuildStage() {
  const { width, height } = vizSize();
  stage = createStage(els.viz(), { width, height, fit: sceneFit() });
  drawBase(stage, {
    basemap: DATA.basemap,
    terrain: DATA.terrain,
    showTerrain: state.showTerrain,
  });
  renderStormLayers();
}

function clearStormLayers() {
  for (const name of STORM_LAYERS) stage.layers[name].selectAll("*").remove();
}

function renderStormLayers() {
  if (!stage) return;
  clearStormLayers();
  const scene = currentScene();

  if (scene.mode === "overview") return renderOverview();
  if (scene.mode === "compare") return renderCompare();
  return renderSingle();
}

function renderOverview() {
  const tracks =
    state.legendCat != null
      ? DATA.overview.tracks.filter((track) => track.peakCat === state.legendCat)
      : DATA.overview.tracks;

  drawOverviewTracks(stage, tracks, {
    highlightCat: state.legendCat,
    onHover: (event, track) =>
      showTooltip(
        event,
        `<strong>${track.name} ${track.year}</strong><br>Peak ${categoryLabel(track.peakCat)}<br>${
          track.hit ? "Crossed the Taiwan coast" : "Stayed offshore"
        }`
      ),
    onLeave: hideTooltip,
  });
  drawAnnotations(stage, resolveGeoAnnotations(stage, overviewAnnotations()));
}

function renderSingle() {
  const entry = activeStorm();
  if (!entry) return;

  const upto = Math.min(state.frame, entry.track.length - 1);
  const walked = entry.track.slice(0, upto + 1);

  if (state.showAllTracks) {
    drawOverviewTracks(stage, DATA.overview.tracks, { dimmed: true });
  }
  if (state.showSwath) drawSwath(stage, walked);
  drawTrack(stage, entry.track, { className: "storm__track--future", dashed: true });
  drawTrack(stage, walked, { color: categoryColor(entry.track[upto].cat) });

  if (entry.landfall && upto >= entry.landfall.index) {
    drawLandfall(stage, entry.landfall, { label: `Landfall · ${formatTime(entry.landfall.time)}` });
  }
  if (state.showWindField) drawWindField(stage, entry.track[upto]);

  drawDots(stage, walked, {
    activeIndex: upto,
    onHover: (event, point) => {
      state.hoverPoint = point;
      renderReadout();
      showTooltip(event, pointTooltip(entry, point));
    },
    onLeave: () => {
      state.hoverPoint = null;
      renderReadout();
      hideTooltip();
    },
  });
  drawGlyph(stage, entry.track[upto]);

  const scene = currentScene();
  const configs = scene.mode === "single" && entry.name === HERO ? heroAnnotations(entry) : [];
  drawAnnotations(stage, resolveTrackAnnotations(stage, entry.track, configs, upto), { manualLayout: true });
}

function renderCompare() {
  const entries = COMPARE.map(storm);
  const hasFocus = state.focusName != null;

  // Both storms peaked at the same category, so they carry the same track
  // colour by rule. The focused one is separated by weight, not by hue.
  for (const entry of entries) {
    const focused = hasFocus && entry.name === state.focusName;
    if (state.showSwath && focused) drawSwath(stage, entry.track);
    drawTrack(stage, entry.track, {
      color: categoryColor(entry.peakCat),
      className: hasFocus && !focused ? "storm__track--muted" : "",
      dashed: hasFocus && !focused,
    });
    if (entry.landfall) drawLandfall(stage, entry.landfall, { label: `${entry.name} landfall` });
  }

  if (hasFocus) {
    const focus = storm(state.focusName);
    const { closest } = keyIndices(focus);
    if (state.showWindField) drawWindField(stage, focus.track[closest]);
    drawGlyph(stage, focus.track[closest]);
  }

  for (const entry of entries) {
    drawDots(stage, entry.track, {
      dimmed: hasFocus && entry.name !== state.focusName,
      onHover: (event, point) => showTooltip(event, pointTooltip(entry, point)),
      onLeave: hideTooltip,
    });
  }

  drawCornerAnnotations(stage, compareAnnotations(state.focusName), { manualLayout: true });
}

function pointTooltip(entry, point) {
  return `<strong>${entry.name} ${entry.year}</strong><br>${formatTime(point.time)}<br>${categoryLabel(
    point.cat
  )} · ${knots(point.wind)}<br>Moving ${compass(point.dir)} at ${point.speed ?? "--"} kt`;
}

// ---------------------------------------------------------------------------
// chrome
// ---------------------------------------------------------------------------

function legendDetailText(entry) {
  return `<strong>${entry.label}</strong> · ${entry.range}<br>${entry.rank} peak winds — higher category = more severe`;
}

function syncLegendChrome() {
  const detail = document.getElementById("legend-detail");
  const entry = state.legendCat == null ? null : category(state.legendCat);
  if (detail) {
    if (entry && entry.range) {
      detail.hidden = false;
      detail.innerHTML = legendDetailText(entry);
    } else {
      detail.hidden = true;
      detail.innerHTML = "";
    }
  }

  document.querySelectorAll(".legend__item[data-cat]").forEach((item) => {
    const match = state.legendCat != null && Number(item.dataset.cat) === state.legendCat;
    item.classList.toggle("is-active", match);
    item.setAttribute("aria-pressed", match ? "true" : "false");
  });
}

function setLegendHighlight(cat) {
  state.legendCat = cat;
  syncLegendChrome();
  // Only the corridor overview colours tracks by peak category.
  if (currentScene().mode === "overview") renderStormLayers();
}

function renderLegend() {
  const legend = els.legend();
  legend.innerHTML = "";

  const caption = document.createElement("p");
  caption.className = "legend__caption";
  caption.textContent = "Peak severity";
  caption.title =
    "Saffir–Simpson peak intensity: how strong the storm ever got. Weak (TD) → strong (C5). Not what Taiwan received.";
  legend.appendChild(caption);

  const scale = document.createElement("p");
  scale.className = "legend__scale";
  scale.textContent = "Weak → strong";
  legend.appendChild(scale);

  const list = document.createElement("ul");
  list.className = "legend__items";
  list.setAttribute("aria-label", "Filter tracks by peak category");

  for (const entry of CATEGORIES) {
    const item = document.createElement("li");
    item.className = "legend__item";
    item.dataset.cat = String(entry.cat);
    item.setAttribute("role", "button");
    item.setAttribute("aria-pressed", "false");
    item.tabIndex = 0;
    item.innerHTML = `<span class="legend__swatch" style="background:${entry.color}"></span><span class="legend__short">${entry.short}</span>`;
    item.setAttribute(
      "aria-label",
      `${entry.label}, ${entry.range}. ${entry.rank} peak severity. Hover to pick out these tracks.`
    );
    item.addEventListener("mouseenter", () => setLegendHighlight(entry.cat));
    item.addEventListener("focus", () => setLegendHighlight(entry.cat));
    list.appendChild(item);
  }
  // Clear only when leaving the whole row, so moving TD→C5 does not flicker.
  list.addEventListener("mouseleave", () => setLegendHighlight(null));
  list.addEventListener("focusout", (event) => {
    if (!list.contains(event.relatedTarget)) setLegendHighlight(null);
  });
  legend.appendChild(list);

  const detail = document.createElement("p");
  detail.className = "legend__detail";
  detail.id = "legend-detail";
  detail.hidden = true;
  legend.appendChild(detail);
}

function renderReadout() {
  const scene = currentScene();
  const entry = activeStorm();
  const readout = els.readout();

  if (!entry || scene.mode === "overview") {
    readout.hidden = true;
    return;
  }
  readout.hidden = false;

  const point = state.hoverPoint ?? (scene.mode === "compare" ? entry.track[keyIndices(entry).closest] : activePoint());
  if (!point) return;

  document.getElementById("readout-name").textContent = `${entry.name} ${entry.year}`;
  const cat = category(point.cat);
  const badge = document.getElementById("readout-cat");
  badge.textContent = cat.short;
  badge.style.background = cat.color;
  badge.title = cat.label;

  document.getElementById("readout-time").textContent = formatTime(point.time);
  document.getElementById("readout-wind").textContent = `${knots(point.wind)} · ${kmh(point.wind)}`;
  document.getElementById("readout-pres").textContent = point.pres ? `${point.pres} mb` : "--";
  document.getElementById("readout-move").textContent =
    point.dir != null ? `${compass(point.dir)} ${point.speed ?? "--"} kt` : "--";
  document.getElementById("readout-source").textContent = `Wind field: ${
    RADII_SOURCE_LABEL[point.radiiSource] ?? RADII_SOURCE_LABEL.none
  }`;
}

function statRow(key, value, note = "") {
  return `<div class="panel__stat"><span class="panel__stat-key">${key}</span><span class="panel__stat-value">${value}</span>${
    note ? `<span class="panel__stat-note">${note}</span>` : ""
  }</div>`;
}

/** Exposure ranking. The whole argument in one chart. */
function exposureChart(highlight = []) {
  const rows = [...DATA.storms].sort((a, b) => b.exposureHours - a.exposureHours);
  const max = d3.max(rows, (r) => r.exposureHours) || 1;

  const bars = rows
    .map((row) => {
      const width = Math.max((row.exposureHours / max) * 100, 1.5);
      const on = highlight.includes(row.name);
      return `<li class="bars__row${on ? " is-highlight" : ""}">
        <span class="bars__label">${row.name}</span>
        <span class="bars__track">
          <span class="bars__fill" style="width:${width}%;background:${categoryColor(row.peakCat)}"></span>
        </span>
        <span class="bars__value">${row.exposureHours} h</span>
        <span class="bars__cat">C${row.peakCat < 0 ? "TD" : row.peakCat}</span>
      </li>`;
    })
    .join("");

  return `<ol class="bars">${bars}</ol>
    <p class="panel__note">Bar length is hours inside the 34 kt wind field — contact time, not a damage tally. Rain and terrain matter too, but the ranking scrambles peak category completely.</p>`;
}

function stormPanel(entry) {
  const landfall = entry.landfall
    ? `${formatDay(entry.landfall.time)}, ${categoryLabel(entry.landfall.cat)}`
    : `None — closest ${Math.round(entry.closestKm)} km`;

  return `
    <p class="panel__eyebrow">${entry.year}</p>
    <h3 class="panel__title">${entry.name}</h3>
    ${statRow("Hours in gale winds", `${entry.exposureHours} h`, "34 kt field over Taiwan")}
    ${statRow("Peak intensity", `${categoryLabel(entry.peakCat)} · ${knots(entry.peakWind)}`)}
    ${statRow("Lowest pressure", `${entry.minPres} mb`)}
    ${statRow("Landfall", landfall)}
    ${statRow("Slowest near Taiwan", entry.minSpeedKt != null ? `${entry.minSpeedKt} kt` : "--", "translation speed")}
  `;
}

function renderPanel() {
  const scene = currentScene();
  const panel = els.panel();

  if (scene.mode === "overview") {
    const { count, hits } = DATA.overview;
    panel.innerHTML = `
      <p class="panel__eyebrow">1980 – 2024</p>
      <h3 class="panel__title">The corridor</h3>
      ${statRow("Storms within 400 km", String(count))}
      ${statRow("Crossed the coast", `${hits}`, `${Math.round((hits / count) * 100)}% of them`)}
      <p class="panel__note">Colour marks peak intensity somewhere in a storm's life, not its strength at Taiwan. Hold on to that gap — the next three scenes are about how wide it gets.</p>`;
    return;
  }

  if (scene.mode === "compare") {
    const buttons = COMPARE.map((name) => {
      const entry = storm(name);
      return `<button class="panel__toggle${
        name === state.focusName ? " is-active" : ""
      }" type="button" data-focus="${name}">${entry.name} ${entry.year}</button>`;
    }).join("");

    panel.innerHTML = `
      <p class="panel__eyebrow">Same category, different result</p>
      <h3 class="panel__title">Exposure ranking</h3>
      <div class="panel__toggles">${buttons}</div>
      ${exposureChart(COMPARE)}`;
    return;
  }

  const entry = activeStorm();
  if (!entry) return;

  const impactNote =
    scene.mode === "single" && entry.name === HERO
      ? `<p class="panel__note">Official toll: 673 deaths, mostly from flooding in the south. The lowest peak category in this story; the highest human cost.</p>`
      : "";

  panel.innerHTML =
    stormPanel(entry) +
    impactNote +
    (scene.mode === "explore" ? exposureChart([entry.name]) : "");
}

function syncLayerButtons() {
  document.querySelectorAll("[data-layer]").forEach((button) => {
    button.classList.toggle("is-active", state[LAYER_KEYS[button.dataset.layer]]);
  });
}

function renderStormChips() {
  const wrap = els.stormChips();
  wrap.innerHTML = "";
  for (const entry of DATA.storms) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `explore-bar__btn${entry.name === state.stormName ? " is-active" : ""}`;
    button.dataset.storm = entry.name;
    button.textContent = `${entry.name} ${entry.year}`;
    wrap.appendChild(button);
  }
}

function renderPlayback() {
  const scene = currentScene();
  const playback = els.playback();
  playback.hidden = !scene.playback;
  if (!scene.playback) return;

  const entry = activeStorm();
  const { start, end } = focusRange(entry);
  const scrub = els.scrub();
  scrub.min = String(start);
  scrub.max = String(end);
  scrub.value = String(state.frame);
  renderDayTicks(entry);

  const point = activePoint();
  els.frameLabel().textContent = point ? formatTime(point.time) : "";
  els.playIcon().textContent = state.playing ? "❚❚" : "▶";
  els.playText().textContent = state.playing ? "Pause" : "Play";
  els.playBtn().setAttribute("aria-label", state.playing ? "Pause animation" : "Play animation");
}

function updateChrome() {
  const scene = currentScene();
  els.sceneLabel().textContent = `Scene ${scene.id} of ${SCENES.length}`;
  els.sceneTitle().textContent = scene.title;
  els.sceneCopy().textContent = scene.copy;
  els.hint().textContent = scene.hint;

  els.btnBack().disabled = state.sceneIndex === 1;
  const atEnd = state.sceneIndex === SCENES.length;
  els.btnNext().disabled = atEnd;
  els.btnNext().textContent = atEnd ? "End" : "Next";

  state.exploreUnlocked = scene.mode === "explore";
  els.exploreBar().hidden = !state.exploreUnlocked;
  els.stage().classList.toggle("has-explore", state.exploreUnlocked);

  const dots = els.dots();
  dots.innerHTML = "";
  for (const item of SCENES) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "story__dot";
    button.setAttribute("aria-label", `Go to scene ${item.id}: ${item.title}`);
    if (item.id === state.sceneIndex) button.classList.add("is-active");
    else if (item.id < state.sceneIndex) button.classList.add("is-done");
    // The final scene stays locked until the guided run has been seen once.
    const locked = item.id === SCENES.length && !state.hasReachedExplore;
    button.disabled = locked;
    button.addEventListener("click", () => setScene(item.id));
    li.appendChild(button);
    dots.appendChild(li);
  }
}

/** Full render: chrome, map and panel. */
function render() {
  updateChrome();
  hideTooltip();
  rebuildStage();
  renderPanel();
  renderPlayback();
  renderReadout();
}

/** Playback render: storm layers and the moving readouts only. */
function renderFrame() {
  renderStormLayers();
  renderPlayback();
  renderReadout();
}

// ---------------------------------------------------------------------------
// triggers
// ---------------------------------------------------------------------------

function setScene(index) {
  stopPlayback();
  state.sceneIndex = Math.min(Math.max(index, 1), SCENES.length);
  state.hoverPoint = null;
  state.legendCat = null;

  const scene = currentScene();
  if (scene.mode === "single") state.stormName = scene.storm;
  if (scene.mode === "compare") state.focusName = COMPARE[0];
  if (scene.id === SCENES.length) state.hasReachedExplore = true;

  state.frame = guidedFrame(activeStorm());
  if (scene.mode === "explore") renderStormChips();
  render();
  syncLegendChrome();
}

function startPlayback() {
  const entry = activeStorm();
  if (!entry) return;
  const { start, end } = focusRange(entry);
  if (state.frame >= end) state.frame = start;

  // Scene 4 loops so you can leave it running while comparing storms.
  const loop = currentScene().mode === "explore";
  state.playing = true;
  state.hoverPoint = null;
  timer = d3.interval(() => {
    state.frame += 1;
    if (state.frame > end) {
      if (loop) {
        state.frame = start;
      } else {
        state.frame = end;
        stopPlayback();
      }
    }
    renderFrame();
  }, FRAME_MS);
  renderFrame();
}

function stopPlayback() {
  if (timer) timer.stop();
  timer = null;
  state.playing = false;
}

function togglePlayback() {
  if (state.playing) {
    stopPlayback();
    renderPlayback();
  } else {
    startPlayback();
  }
}

function showTooltip(event, html) {
  const tip = els.tooltip();
  tip.innerHTML = html;
  tip.classList.add("is-visible");
  tip.setAttribute("aria-hidden", "false");
  tip.style.left = `${event.clientX}px`;
  tip.style.top = `${event.clientY}px`;
}

function hideTooltip() {
  const tip = els.tooltip();
  tip.classList.remove("is-visible");
  tip.setAttribute("aria-hidden", "true");
}

function bindNav() {
  els.btnBack().addEventListener("click", () => setScene(state.sceneIndex - 1));
  els.btnNext().addEventListener("click", () => setScene(state.sceneIndex + 1));

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => rebuildStage(), 140);
  });

  window.addEventListener("keydown", (event) => {
    // Arrows already mean something inside a slider; on a focused Next button
    // they mean nothing, so scene navigation should still work there.
    if (event.target.matches("input, select, textarea")) return;
    if (event.key === "ArrowRight") setScene(state.sceneIndex + 1);
    if (event.key === "ArrowLeft") setScene(state.sceneIndex - 1);
  });
}

function bindControls() {
  els.playBtn().addEventListener("click", togglePlayback);

  els.scrub().addEventListener("input", (event) => {
    stopPlayback();
    state.frame = Number(event.target.value);
    state.hoverPoint = null;
    renderFrame();
  });

  els.stormChips().addEventListener("click", (event) => {
    const button = event.target.closest("[data-storm]");
    if (!button || button.dataset.storm === state.stormName) return;

    const wasPlaying = state.playing;
    stopPlayback();
    state.stormName = button.dataset.storm;
    state.hoverPoint = null;

    const entry = activeStorm();
    const { start } = focusRange(entry);
    state.frame = wasPlaying ? start : guidedFrame(entry);

    renderStormChips();
    rebuildStage();
    renderPanel();
    renderPlayback();
    renderReadout();
    if (wasPlaying) startPlayback();
  });

  document.querySelectorAll("[data-layer]").forEach((button) => {
    button.addEventListener("click", () => {
      const key = LAYER_KEYS[button.dataset.layer];
      state[key] = !state[key];
      button.classList.toggle("is-active", state[key]);
      rebuildStage();
    });
  });

  els.btnReset().addEventListener("click", () => {
    stopPlayback();
    Object.assign(state, {
      stormName: HERO,
      focusName: COMPARE[0],
      showWindField: true,
      showSwath: true,
      showAllTracks: false,
      showTerrain: true,
      hoverPoint: null,
    });
    state.frame = guidedFrame(activeStorm());
    syncLayerButtons();
    renderStormChips();
    render();
  });

  // Scene 3 focus toggle lives inside the panel, which is re-rendered often.
  els.panel().addEventListener("click", (event) => {
    const button = event.target.closest("[data-focus]");
    if (!button) return;
    state.focusName = button.dataset.focus;
    renderPanel();
    renderStormLayers();
    renderReadout();
  });
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

async function loadData() {
  const [storms, overview, basemap, terrain] = await Promise.all([
    d3.json("data/storms.json"),
    d3.json("data/overview.json"),
    d3.json("data/basemap.json"),
    d3.json("data/terrain.json").catch(() => null),
  ]);

  DATA = {
    storms: storms.storms,
    byName: new Map(storms.storms.map((entry) => [entry.name, entry])),
    overview,
    basemap,
    terrain,
  };
}

async function main() {
  bindNav();
  try {
    await loadData();
  } catch (error) {
    els.viz().innerHTML = `<p class="story__error">Failed to load data. Serve the <code>client/</code> folder over HTTP.<br>${error}</p>`;
    return;
  }
  bindControls();
  renderLegend();
  renderStormChips();
  setScene(1);
}

main();
