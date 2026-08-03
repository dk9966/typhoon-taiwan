/**
 * Storm layers: track, wind field, gale swath, cyclone glyph, landfall marker.
 *
 * Draw order within a scene is swath, tracks, wind field, dots, glyph, so the
 * live storm always sits above its own history.
 */

import { windFieldPolygon, destination, KM_PER_NMI } from "./geo.js";
import { categoryColor, windRadius } from "./scale.js";

const d3 = window.d3;

/** Neutral slate for storms that never reached the coast. */
const PASSED_BY = "#5f7d9c";

/** The three wind thresholds a forecast office publishes, weakest first. */
const WIND_FIELDS = [
  { key: "r34", knots: 34, className: "storm__field--gale" },
  { key: "r50", knots: 50, className: "storm__field--storm" },
  { key: "r64", knots: 64, className: "storm__field--hurricane" },
];

export function trackLine(stage, points) {
  const line = { type: "LineString", coordinates: points.map((p) => [p.lon, p.lat]) };
  return stage.path(line);
}

/**
 * Context tracks for the overview scene.
 *
 * Only the storms that reached the coast get colour. Colouring all 368 by
 * category turns the frame into confetti and argues the opposite of the point:
 * in this scene what matters is whether a storm arrived, not how strong it got.
 */
export function drawOverviewTracks(stage, tracks, { onHover, onLeave, dimmed = false, highlightCat = null } = {}) {
  const selection = stage.layers.tracks
    .append("g")
    .selectAll("path")
    .data(tracks)
    .join("path")
    .attr("class", (d) => {
      // When a legend category is active, only those tracks are drawn; lift them
      // just enough to read clearly against the basemap.
      const lifted = highlightCat != null && d.peakCat === highlightCat;
      return [
        "storm__ghost",
        d.hit ? "storm__ghost--hit" : "",
        dimmed ? "is-dimmed" : "",
        lifted ? "is-lifted" : "",
      ]
        .filter(Boolean)
        .join(" ");
    })
    // A highlighted category takes its legend colour even if it never arrived,
    // so hovering the C5 swatch lights up C5 storms rather than slate lines.
    .attr("stroke", (d) =>
      d.hit || d.peakCat === highlightCat ? categoryColor(d.peakCat) : PASSED_BY
    )
    .attr("d", (d) => stage.path({ type: "LineString", coordinates: d.pts }));

  // SVG paints in document order, so a thicker line still hides behind whatever
  // was drawn after it.
  if (highlightCat != null) selection.filter((d) => d.peakCat === highlightCat).raise();

  if (onHover) {
    selection
      .on("mousemove", (event, d) => onHover(event, d))
      .on("mouseleave", onLeave ?? null);
  }
  return selection;
}

/**
 * The gale swath: every 34 kt footprint along the track merged into one shape.
 *
 * Rendered as a single path holding one subpath per analysis. With a nonzero
 * fill rule the overlapping rings read as their union, which avoids pulling in
 * a polygon-clipping library for a purely visual result.
 */
export function drawSwath(stage, points, { className = "" } = {}) {
  const subpaths = [];
  for (const point of points) {
    if (!point.r34 || point.radiiSource === "none") continue;
    const polygon = windFieldPolygon([point.lon, point.lat], point.r34, 48);
    const d = polygon && stage.path(polygon);
    if (d) subpaths.push(d);
  }
  if (!subpaths.length) return;

  stage.layers.swath
    .append("path")
    .attr("class", `storm__swath ${className}`.trim())
    .attr("fill-rule", "nonzero")
    .attr("d", subpaths.join(" "));
}

export function drawTrack(stage, points, { color = null, className = "", dashed = false } = {}) {
  if (points.length < 2) return;
  stage.layers.tracks
    .append("path")
    .attr("class", `storm__track ${className}`.trim())
    .attr("stroke", color)
    .attr("stroke-dasharray", dashed ? "5 4" : null)
    .attr("d", trackLine(stage, points));
}

/**
 * Position dots, radius by wind and fill by category.
 *
 * Each call gets its own group so that drawing a second storm into the same
 * layer adds to it rather than replacing the first storm's dots.
 */
export function drawDots(stage, points, { onHover, onLeave, activeIndex = -1, dimmed = false } = {}) {
  const projected = points
    .map((point, i) => ({ point, i, xy: stage.projection([point.lon, point.lat]) }))
    .filter((d) => d.xy);

  const selection = stage.layers.dots
    .append("g")
    .selectAll("circle")
    .data(projected)
    .join("circle")
    .attr("class", (d) => `storm__dot${d.i === activeIndex ? " is-active" : ""}${dimmed ? " is-dimmed" : ""}`)
    .attr("cx", (d) => d.xy[0])
    .attr("cy", (d) => d.xy[1])
    .attr("r", (d) => windRadius(d.point.wind))
    .attr("fill", (d) => categoryColor(d.point.cat));

  if (onHover) {
    selection
      .on("mousemove", (event, d) => onHover(event, d.point, d.i))
      .on("mouseleave", onLeave ?? null);
  }
  return selection;
}

/**
 * The three nested wind-radius shapes at one analysis time.
 *
 * When the radii were estimated rather than reported the outline is dashed and
 * the readout says so, so a modelled shape never passes for an observed one.
 */
export function drawWindField(stage, point) {
  if (!point) return;
  const estimated = point.radiiSource === "est";

  for (const field of WIND_FIELDS) {
    const radii = point[field.key];
    if (!radii) continue;
    const polygon = windFieldPolygon([point.lon, point.lat], radii);
    const d = polygon && stage.path(polygon);
    if (!d) continue;

    stage.layers.windfield
      .append("path")
      .attr("class", `storm__field ${field.className}${estimated ? " storm__field--estimated" : ""}`)
      .attr("d", d);
  }
}

/** Pixel length of a ground distance at the storm's position. */
function pixelsFor(stage, center, km) {
  const here = stage.projection(center);
  const there = stage.projection(destination(center, 90, km));
  if (!here || !there) return 0;
  return Math.abs(there[0] - here[0]);
}

/** One logarithmic spiral arm, from the eye wall outward. */
function spiralArm(inner, outer, sweep = Math.PI * 1.15, steps = 36) {
  const growth = Math.log(outer / inner) / sweep;
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    const theta = (sweep * i) / steps;
    const r = inner * Math.exp(growth * theta);
    points.push([r * Math.cos(theta), r * Math.sin(theta)]);
  }
  return d3.line().curve(d3.curveCatmullRom)(points);
}

/**
 * The broadcast cyclone symbol at the live position: two spiral arms turning
 * counter-clockwise, which is the real rotation of a northern-hemisphere storm.
 * Sized from the radius of maximum winds when the agency reported one.
 */
export function drawGlyph(stage, point) {
  if (!point) return;
  const center = [point.lon, point.lat];
  const xy = stage.projection(center);
  if (!xy) return;

  const rmwKm = (point.rmw ?? 25) * KM_PER_NMI;
  const eye = Math.max(3, Math.min(pixelsFor(stage, center, rmwKm), 14));
  const reach = eye * 3.1;
  const color = categoryColor(point.cat);

  const group = stage.layers.glyph
    .append("g")
    .attr("class", "storm__glyph")
    .attr("transform", `translate(${xy[0]}, ${xy[1]})`);

  group
    .append("circle")
    .attr("class", "storm__glyph-halo")
    .attr("r", reach)
    .attr("fill", color);

  const spin = group.append("g").attr("class", "storm__glyph-spin");
  const arm = spiralArm(eye * 0.85, reach);
  for (const rotation of [0, 180]) {
    spin
      .append("path")
      .attr("class", "storm__glyph-arm")
      .attr("stroke", color)
      .attr("stroke-width", Math.max(1.6, eye * 0.42))
      .attr("transform", `rotate(${rotation})`)
      .attr("d", arm);
  }

  group.append("circle").attr("class", "storm__glyph-eye").attr("r", eye * 0.42).attr("stroke", color);
}

export function drawLandfall(stage, landfall, { label = "Landfall" } = {}) {
  if (!landfall) return;
  const xy = stage.projection([landfall.lon, landfall.lat]);
  if (!xy) return;

  const group = stage.layers.landfall
    .append("g")
    .attr("class", "storm__landfall")
    .attr("transform", `translate(${xy[0]}, ${xy[1]})`);

  group.append("circle").attr("class", "storm__landfall-ring").attr("r", 9);
  group.append("path").attr("class", "storm__landfall-cross").attr("d", "M-13,0H13M0,-13V13");
  group.append("text").attr("class", "storm__landfall-label").attr("y", -16).text(label);
}
