/**
 * The map stage: projection, ocean, terrain, and land.
 *
 * Every scene draws onto the same stage so the frame never changes shape
 * between scenes; only the fitted extent and the storm layers on top move.
 */

import { contourTransform } from "./geo.js";

const d3 = window.d3;

export const TAIWAN_CENTER = [120.96, 23.75];

/** Hypsometric steps. Below 250 m the contour would just trace the coastline. */
const TERRAIN_STEPS = [
  { threshold: 250, color: "#1f3a2e" },
  { threshold: 750, color: "#2d4a33" },
  { threshold: 1500, color: "#4a5a35" },
  { threshold: 2500, color: "#7d6f42" },
  { threshold: 3500, color: "#b09a6d" },
];

const LAYER_ORDER = [
  "ocean",
  "graticule",
  "land",
  "terrain",
  "swath",
  "windfield",
  "tracks",
  // Coastlines sit above the traffic and the wind field. Hundreds of tracks
  // converge on one small island, and a stacked wind field is opaque enough to
  // swallow it, so the subject is drawn back over the top of both.
  "coast",
  "dots",
  "landfall",
  "glyph",
  "annotations",
];

/**
 * Builds the SVG skeleton once per render and returns the layer groups.
 * Scenes only ever touch the groups, never the skeleton.
 */
export function createStage(container, { width, height, fit }) {
  container.innerHTML = "";

  const svg = d3
    .select(container)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("preserveAspectRatio", "xMidYMid meet");

  const projection = d3.geoMercator().fitExtent(
    [
      [8, 8],
      [width - 8, height - 8],
    ],
    fitCorners(fit)
  );
  const path = d3.geoPath(projection);

  const layers = {};
  for (const name of LAYER_ORDER) {
    layers[name] = svg.append("g").attr("class", `map__layer map__layer--${name}`);
  }

  return { svg, layers, projection, path, width, height };
}

/**
 * The fit window as four corner points rather than a polygon.
 *
 * d3-geo winds spherical polygon exteriors clockwise, the opposite of the
 * GeoJSON spec, and a ring wound the other way is read as the whole sphere
 * minus the box - which quietly fits the map to the entire globe. Points carry
 * no winding, and because meridians and parallels are straight lines in
 * Mercator the corners describe the window exactly.
 */
function fitCorners([[west, south], [east, north]]) {
  return {
    type: "MultiPoint",
    coordinates: [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
    ],
  };
}

export function drawOcean(stage) {
  stage.layers.ocean
    .append("rect")
    .attr("class", "map__ocean")
    .attr("width", stage.width)
    .attr("height", stage.height);
}

export function drawGraticule(stage) {
  const graticule = d3.geoGraticule().step([5, 5]);
  stage.layers.graticule
    .append("path")
    .attr("class", "map__graticule")
    .attr("d", stage.path(graticule()));
}

export function drawLand(stage, basemap) {
  const isTaiwan = (feature) => feature.properties.name === "Taiwan";

  stage.layers.land
    .selectAll("path")
    .data(basemap.features)
    .join("path")
    .attr("class", (d) => `map__land${isTaiwan(d) ? " map__land--subject" : ""}`)
    .attr("d", stage.path);

  stage.layers.coast
    .selectAll("path")
    .data(basemap.features)
    .join("path")
    .attr("class", (d) => `map__coast${isTaiwan(d) ? " map__coast--subject" : ""}`)
    .attr("d", stage.path);
}

/**
 * Elevation grid to filled contour bands.
 *
 * d3.contours works in grid index space, so the generated MultiPolygons are
 * pushed through a transform that converts index to lon/lat and then through
 * the map projection. That keeps the terrain registered to the coastline at
 * any zoom instead of drifting.
 */
export function drawTerrain(stage, terrain) {
  if (!terrain) return;

  const contours = d3
    .contours()
    .size([terrain.width, terrain.height])
    .thresholds(TERRAIN_STEPS.map((step) => step.threshold))(terrain.values);

  const geoPath = d3.geoPath(contourTransform(terrain, stage.projection));

  stage.layers.terrain
    .selectAll("path")
    .data(contours)
    .join("path")
    .attr("class", "map__terrain")
    .attr("fill", (_, i) => TERRAIN_STEPS[i].color)
    .attr("d", geoPath);
}

export function drawBase(stage, { basemap, terrain, showTerrain = true }) {
  drawOcean(stage);
  drawGraticule(stage);
  drawLand(stage, basemap);
  if (showTerrain) drawTerrain(stage, terrain);
}

export { TERRAIN_STEPS };
