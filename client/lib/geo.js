/**
 * Spherical geometry for the storm layers.
 *
 * Everything here returns GeoJSON in lon/lat so that d3.geoPath applies the
 * projection. Building the shapes in screen pixels instead would make a wind
 * field a flat circle, which is wrong the moment the projection bends.
 */

const d3 = window.d3;

const EARTH_KM = 6371.0088;
export const KM_PER_NMI = 1.852;
const TO_RAD = Math.PI / 180;
const TO_DEG = 180 / Math.PI;

export function haversineKm([lon1, lat1], [lon2, lat2]) {
  const p1 = lat1 * TO_RAD;
  const p2 = lat2 * TO_RAD;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * TO_RAD;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(a));
}

/** Point reached by travelling `distanceKm` from [lon, lat] along `bearing`. */
export function destination([lon, lat], bearing, distanceKm) {
  const angular = distanceKm / EARTH_KM;
  const p1 = lat * TO_RAD;
  const b = bearing * TO_RAD;
  const sinP1 = Math.sin(p1);
  const cosP1 = Math.cos(p1);
  const sinA = Math.sin(angular);
  const cosA = Math.cos(angular);

  const p2 = Math.asin(sinP1 * cosA + cosP1 * sinA * Math.cos(b));
  const l2 = lon * TO_RAD + Math.atan2(Math.sin(b) * sinA * cosP1, cosA - sinP1 * Math.sin(p2));
  return [((l2 * TO_DEG + 540) % 360) - 180, p2 * TO_DEG];
}

/**
 * Radius toward `bearing` given four quadrant maxima [NE, SE, SW, NW].
 *
 * The source data holds one value per 90 degree quadrant, which drawn literally
 * gives four hard steps. Blending between the two nearest quadrant centres
 * smooths the joins without claiming more extent than was reported. Mirrors
 * `quadrant_radius_nmi` in prepare_data.py so the page and the exposure
 * statistic describe the same shape.
 */
export function quadrantRadiusNmi(radii, bearing) {
  if (!radii) return 0;
  const pos = (((bearing - 45) % 360) + 360) % 360 / 90;
  const i = Math.floor(pos) % 4;
  const j = (i + 1) % 4;
  const raw = pos - Math.floor(pos);
  const t = raw * raw * (3 - 2 * raw);
  return radii[i] * (1 - t) + radii[j] * t;
}

/**
 * Closed ring around a storm centre describing one wind threshold.
 * Returns a GeoJSON Polygon, or null when the threshold was not reached.
 */
export function windFieldPolygon(center, radiiNmi, steps = 96) {
  if (!radiiNmi || radiiNmi.every((r) => !r)) return null;
  const ring = [];
  for (let i = 0; i <= steps; i += 1) {
    const bearing = (360 * i) / steps;
    const km = quadrantRadiusNmi(radiiNmi, bearing) * KM_PER_NMI;
    ring.push(km > 0 ? destination(center, bearing, km) : center.slice());
  }
  return { type: "Polygon", coordinates: [ring] };
}

/**
 * Projects d3.contours output, which comes back in grid index space.
 *
 * A contour vertex at (x, y) sits half a cell in from the sample at
 * (x - 0.5, y - 0.5), so undo that offset before mapping the index to lon/lat
 * and handing the pair to the map projection. Row 0 of the grid is the northern
 * edge, matching the order prepare_data.py writes.
 */
export function contourTransform(grid, projection) {
  const [west, south, east, north] = grid.bbox;
  const spanLon = (east - west) / (grid.width - 1);
  const spanLat = (north - south) / (grid.height - 1);

  return d3.geoTransform({
    point(x, y) {
      const lon = west + (x - 0.5) * spanLon;
      const lat = north - (y - 0.5) * spanLat;
      const projected = projection([lon, lat]);
      if (projected) this.stream.point(projected[0], projected[1]);
    },
  });
}
