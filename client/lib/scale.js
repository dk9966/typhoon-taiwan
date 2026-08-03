/**
 * Saffir-Simpson bins, colours and the formatters shared by every scene.
 *
 * Category numbers match the IBTrACS USA_SSHS field: -1 tropical depression,
 * 0 tropical storm, 1-5 Saffir-Simpson. -5 means the agency did not classify.
 */

/** Peak Saffir–Simpson severity. Higher number = stronger peak winds. */
export const CATEGORIES = [
  { cat: -1, key: "td", label: "Tropical depression", short: "TD", color: "#5b7fa6", range: "< 34 kt", rank: "Weakest" },
  { cat: 0, key: "ts", label: "Tropical storm", short: "TS", color: "#3fb6c9", range: "34–63 kt", rank: "Weak" },
  { cat: 1, key: "c1", label: "Category 1", short: "C1", color: "#63d16a", range: "64–82 kt", rank: "Moderate" },
  { cat: 2, key: "c2", label: "Category 2", short: "C2", color: "#f4e04d", range: "83–95 kt", rank: "Strong" },
  { cat: 3, key: "c3", label: "Category 3", short: "C3", color: "#f6a13c", range: "96–112 kt", rank: "Major" },
  { cat: 4, key: "c4", label: "Category 4", short: "C4", color: "#ef5f4b", range: "113–136 kt", rank: "Very strong" },
  { cat: 5, key: "c5", label: "Category 5", short: "C5", color: "#d94ac8", range: "≥ 137 kt", rank: "Strongest" },
];

const BY_CAT = new Map(CATEGORIES.map((entry) => [entry.cat, entry]));
const UNKNOWN = { cat: -5, key: "unknown", label: "Unclassified", short: "--", color: "#6b7280" };

export function category(cat) {
  return BY_CAT.get(cat) ?? UNKNOWN;
}

export function categoryColor(cat) {
  return category(cat).color;
}

export function categoryLabel(cat) {
  return category(cat).label;
}

/** Track dot radius. Square-root keeps area proportional to wind. */
export function windRadius(wind) {
  if (wind == null) return 2.4;
  return 2.2 + Math.sqrt(Math.max(wind - 20, 0)) * 0.62;
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

export function compass(degrees) {
  if (degrees == null) return "--";
  return COMPASS[Math.round((degrees % 360) / 22.5) % 16];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "7 Aug, 12:00 UTC" - IBTrACS timestamps are already UTC. */
export function formatTime(iso) {
  if (!iso) return "--";
  const date = new Date(iso);
  const hh = String(date.getUTCHours()).padStart(2, "0");
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}, ${hh}:00 UTC`;
}

export function formatDay(iso) {
  if (!iso) return "--";
  const date = new Date(iso);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function knots(wind) {
  return wind == null ? "--" : `${wind} kt`;
}

/** Knots to km/h, for readers who do not think in knots. */
export function kmh(wind) {
  return wind == null ? "--" : `${Math.round(wind * 1.852)} km/h`;
}

export const RADII_SOURCE_LABEL = {
  jtwc: "JTWC quadrant radii",
  jma: "JMA radii (30 kt, converted)",
  est: "estimated from wind speed",
  none: "no wind-field data",
};
