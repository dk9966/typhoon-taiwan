/**
 * One annotation template for every scene.
 *
 * Callouts are anchored to a track index rather than to pixels, so the note
 * follows the storm when the projection is refitted or the window resizes.
 * They are always visible - no hover required - as the assignment asks.
 */

const d3 = window.d3;

const DEFAULT_WRAP = 168;
const MIN_WRAP = 124;
const DEFAULT_DX = 46;
const DEFAULT_DY = -38;
const REFERENCE_WIDTH = 680;
const EDGE = 8;

/**
 * Wrap widths and offsets are authored against a ~680px stage. A phone gets
 * barely half that, where a full-width note covers the island it points at, so
 * both shrink with the stage instead of staying at their desktop values.
 */
function layoutScale(width) {
  return Math.min(1, Math.max(0.66, width / REFERENCE_WIDTH));
}

/** A scene config in the shape d3-annotation expects. */
function toAnnotation(item, scale, { scaleOffsets = true } = {}) {
  const offsetScale = scaleOffsets ? scale : 1;
  return {
    note: {
      title: item.title,
      label: item.note,
      wrap: Math.max(MIN_WRAP, Math.round((item.wrap ?? DEFAULT_WRAP) * scale)),
      padding: 7,
      bgPadding: 5,
      // Left-aligned by default: "dynamic" flips the box across the anchor
      // depending on position, which pushes notes off the map edge.
      align: item.align ?? "left",
    },
    x: item.x,
    y: item.y,
    dx: (item.dx ?? DEFAULT_DX) * offsetScale,
    dy: (item.dy ?? DEFAULT_DY) * offsetScale,
  };
}

/**
 * Drawn note boxes, measured in the offset space of their own annotation.
 *
 * The whole note group is measured rather than its background rect: the rect
 * carries a transform of its own, so its box does not sit in the same space as
 * dx/dy. The leader line is a sibling and is free to cross the frame.
 */
function noteBoxes(group) {
  return group
    .selectAll(".annotation")
    .nodes()
    .map((node) => node.querySelector(".annotation-note")?.getBBox() ?? null);
}

/** How far a box of `size` starting at `start` must move to sit inside the frame. */
function shift(start, size, extent) {
  const last = Math.max(extent - EDGE - size, EDGE);
  return Math.min(Math.max(start, EDGE), last) - start;
}

/**
 * Nudges an offset so the note box stays inside the map.
 *
 * Offsets are authored against one fit window, but the projection is refitted
 * per scene and again on resize, so a hand-tuned dx that reads well at one
 * size can hang off the edge at another. Moving the offset rather than the box
 * keeps the leader line attached to the right spot.
 */
function nudgeInside(item, box, { width, height }) {
  if (!box) return item;
  const dx = item.dx + shift(item.x + item.dx + box.x, box.width, width);
  const dy = item.dy + shift(item.y + item.dy + box.y, box.height, height);
  return dx === item.dx && dy === item.dy ? item : { ...item, dx, dy };
}

/**
 * @param {object} stage        stage returned by createStage
 * @param {Array}  annotations  { x, y, title, note, dx, dy, wrap }
 * @param {object} [options]
 * @param {boolean} [options.manualLayout=false]  use dx/dy literally; skip scale + edge nudge
 */
export function drawAnnotations(stage, annotations, { manualLayout = false } = {}) {
  if (!annotations.length || !d3.annotation) return;

  const scale = layoutScale(stage.width);
  const items = annotations.map((item) => toAnnotation(item, scale, { scaleOffsets: !manualLayout }));
  const maker = d3.annotation().type(d3.annotationCallout).annotations(items);

  const group = stage.layers.annotations
    .attr("class", "map__layer map__layer--annotations annotation-group")
    .call(maker);

  if (manualLayout) return;

  // d3-annotation offers no way to measure a note before it exists, and the
  // text wraps on word boundaries, so the height cannot be predicted from the
  // label. The boxes are measured once drawn and only redrawn if one of them
  // landed off the map.
  const boxes = noteBoxes(group);
  const fitted = items.map((item, i) => nudgeInside(item, boxes[i], stage));
  if (fitted.some((item, i) => item !== items[i])) group.call(maker.annotations(fitted));
}

/**
 * Resolves scene annotation configs against a storm track.
 *
 * `anchorIndex` addresses a point on the track; anything past `revealUpTo`
 * is withheld so notes appear as the storm reaches them during playback.
 */
export function resolveTrackAnnotations(stage, track, configs, revealUpTo = Infinity) {
  const resolved = [];
  for (const config of configs) {
    const index = Math.min(config.anchorIndex, track.length - 1);
    if (index > revealUpTo) continue;
    const point = track[index];
    const xy = stage.projection([point.lon, point.lat]);
    if (!xy) continue;
    resolved.push({ ...config, x: xy[0], y: xy[1] });
  }
  return resolved;
}

/** Resolves annotations pinned to a fixed lon/lat rather than to a track. */
export function resolveGeoAnnotations(stage, configs) {
  const resolved = [];
  for (const config of configs) {
    const xy = stage.projection(config.at);
    if (!xy) continue;
    resolved.push({ ...config, x: xy[0], y: xy[1] });
  }
  return resolved;
}

/**
 * Screen-corner labels with no leader line — for compare-scene notes that sit
 * in a fixed corner rather than pointing at the track.
 *
 * @param {object} stage
 * @param {Array}  annotations  { title, note, wrap, stack }
 * @param {"bottom-right"|"bottom-left"|"top-right"|"top-left"} corner
 * @param {boolean} [options.manualLayout=false]  use dx/dy literally; skip edge nudge
 */
export function drawCornerAnnotations(stage, annotations, { corner = "bottom-right", manualLayout = false } = {}) {
  if (!annotations.length || !d3.annotation) return;

  const scale = layoutScale(stage.width);
  const margin = Math.round(12 * scale);
  const stackStep = Math.round(92 * scale);
  const offsetScale = manualLayout ? 1 : scale;

  const items = annotations.map((item, i) => {
    const stack = item.stack ?? i;
    const wrap = Math.max(MIN_WRAP, Math.round((item.wrap ?? DEFAULT_WRAP) * scale));
    let x = margin;
    let y = margin + stack * stackStep;
    let align = "left";

    if (corner === "bottom-right") {
      x = stage.width - margin;
      y = stage.height - margin - stack * stackStep;
      align = "right";
    } else if (corner === "bottom-left") {
      x = margin;
      y = stage.height - margin - stack * stackStep;
    } else if (corner === "top-right") {
      x = stage.width - margin;
      y = margin + stack * stackStep;
      align = "right";
    }

    return {
      note: {
        title: item.title,
        label: item.note,
        wrap,
        padding: 7,
        bgPadding: 5,
        align,
      },
      x,
      y,
      dx: (item.dx ?? 0) * offsetScale,
      dy: (item.dy ?? 0) * offsetScale,
    };
  });

  const maker = d3.annotation().type(d3.annotationLabel).annotations(items);
  const group = stage.layers.annotations
    .attr("class", "map__layer map__layer--annotations annotation-group annotation-group--corner")
    .call(maker);

  if (manualLayout) return;

  const boxes = noteBoxes(group);
  const fitted = items.map((item, i) => nudgeInside(item, boxes[i], stage));
  if (fitted.some((item, i) => item !== items[i])) group.call(maker.annotations(fitted));
}
