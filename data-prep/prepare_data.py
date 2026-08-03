#!/usr/bin/env python3
"""Taiwan Typhoon Tracker - data preparation.

Builds four JSON files in ../client/data from three public sources:

    storms.json    featured storms, full detail with quadrant wind radii
    overview.json  every near-Taiwan track since 1980, decimated
    basemap.json   Natural Earth 10m coastlines clipped to the map window
    terrain.json   SRTM90m elevation grid over Taiwan

Usage:
    cd data-prep
    python3 -m venv .venv && source .venv/bin/activate   # optional, stdlib only
    python3 prepare_data.py                  # all stages, keeps existing outputs
    python3 prepare_data.py --force          # rebuild everything
    python3 prepare_data.py --only terrain   # one stage

Raw downloads are cached in data-prep/raw/ and are gitignored.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW_DIR = ROOT / "raw"
OUT_DIR = ROOT.parent / "client" / "data"

IBTRACS_URL = (
    "https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate"
    "-stewardship-ibtracs/v04r01/access/csv/ibtracs.WP.list.v04r01.csv"
)
NE_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master"
    "/geojson/ne_10m_admin_0_countries.geojson"
)
ELEVATION_URL = "https://api.opentopodata.org/v1/srtm90m"
USER_AGENT = "CS416-narrativeviz/1.0"

# Regional map window. Wide enough to show storms forming east of the Philippines
# and recurving toward Japan, tight enough that Taiwan stays the subject.
MAP_BBOX = (114.0, 16.0, 130.0, 30.0)

# Terrain window: Taiwan proper plus a small margin.
TERRAIN_BBOX = (119.9, 21.8, 122.1, 25.4)
TERRAIN_COLS = 96
TERRAIN_ROWS = 157
ELEVATION_BATCH = 100
ELEVATION_DELAY_S = 1.1

NEAR_KM = 400.0
OVERVIEW_SINCE = 1980
KM_PER_NMI = 1.852
QUADRANT_BEARINGS = (45.0, 135.0, 225.0, 315.0)  # NE, SE, SW, NW

# Spread across the island so "exposure" means the country, not one city.
SAMPLE_POINTS = (
    ("Taipei", 25.04, 121.56),
    ("Taichung", 24.15, 120.67),
    ("Hualien", 23.98, 121.60),
    ("Kaohsiung", 22.63, 120.30),
    ("Hengchun", 22.00, 120.74),
)

# Curated for the narrative; every number attached to them is computed below.
FEATURED = (
    ("HAITANG", 2005),
    ("MORAKOT", 2009),
    ("SOUDELOR", 2015),
    ("NEPARTAK", 2016),
    ("MERANTI", 2016),
    ("MARIA", 2018),
    ("HINNAMNOR", 2022),
    ("GAEMI", 2024),
)


# --------------------------------------------------------------------------
# geometry
# --------------------------------------------------------------------------


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0088
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Initial bearing from point 1 to point 2, degrees east of north."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return math.degrees(math.atan2(y, x)) % 360.0


def quadrant_radius_nmi(radii: list[float] | None, bearing: float) -> float:
    """Radius toward `bearing` from four quadrant values [NE, SE, SW, NW].

    Quadrant values are constant over a 90 degree arc in the source data, which
    renders as four hard steps. Blending between the two nearest quadrant
    centres keeps the shape smooth without inventing extent beyond the reported
    maxima.
    """
    if not radii:
        return 0.0
    # Quadrant centres sit at 45, 135, 225, 315 degrees.
    pos = ((bearing - 45.0) % 360.0) / 90.0
    i = int(pos) % 4
    j = (i + 1) % 4
    t = pos - int(pos)
    # Smoothstep keeps the joins gentle instead of visibly linear.
    t = t * t * (3 - 2 * t)
    return radii[i] * (1 - t) + radii[j] * t


def point_in_ring(lon: float, lat: float, ring: list[list[float]]) -> bool:
    """Ray-casting point-in-polygon."""
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[i - 1]
        if (y1 > lat) != (y2 > lat):
            x_at = x1 + (lat - y1) * (x2 - x1) / (y2 - y1)
            if lon < x_at:
                inside = not inside
    return inside


def _intersect(a: list[float], b: list[float], axis: int, limit: float) -> list[float]:
    other = 1 - axis
    span = b[axis] - a[axis]
    t = 0.0 if span == 0 else (limit - a[axis]) / span
    point = [0.0, 0.0]
    point[axis] = limit
    point[other] = a[other] + (b[other] - a[other]) * t
    return point


def _clip_half_plane(
    ring: list[list[float]], axis: int, limit: float, keep_greater: bool
) -> list[list[float]]:
    def inside(pt: list[float]) -> bool:
        return pt[axis] >= limit if keep_greater else pt[axis] <= limit

    result: list[list[float]] = []
    for i in range(len(ring)):
        cur, prev = ring[i], ring[i - 1]
        cur_in, prev_in = inside(cur), inside(prev)
        if cur_in != prev_in:
            result.append(_intersect(prev, cur, axis, limit))
        if cur_in:
            result.append(cur)
    return result


def clip_ring_to_bbox(ring: list[list[float]], bbox: tuple) -> list[list[float]]:
    """Sutherland-Hodgman clip. Exact here because a bbox is a convex window."""
    west, south, east, north = bbox
    out = ring
    for axis, limit, keep_greater in (
        (0, west, True),
        (0, east, False),
        (1, south, True),
        (1, north, False),
    ):
        if len(out) < 3:
            return []
        out = _clip_half_plane(out, axis, limit, keep_greater)
    return out


# --------------------------------------------------------------------------
# io
# --------------------------------------------------------------------------


def download(url: str, dest: Path, min_bytes: int = 1_000_000) -> Path:
    if dest.exists() and dest.stat().st_size >= min_bytes:
        print(f"  cached {dest.name} ({dest.stat().st_size / 1e6:.1f} MB)", flush=True)
        return dest
    print(f"  downloading {url}", flush=True)
    dest.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request) as response, dest.open("wb") as handle:
        while chunk := response.read(1 << 20):
            handle.write(chunk)
    print(f"  saved {dest.name} ({dest.stat().st_size / 1e6:.1f} MB)", flush=True)
    return dest


def write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"  {path.name}: {path.stat().st_size / 1e6:.2f} MB", flush=True)


def num(value: str) -> float | None:
    value = (value or "").strip()
    if not value:
        return None
    try:
        parsed = float(value)
    except ValueError:
        return None
    return None if parsed <= -999 else parsed


# --------------------------------------------------------------------------
# stage 1 and 2 - storm tracks
# --------------------------------------------------------------------------


def category_from_wind(wind: float | None) -> int:
    """Saffir-Simpson bin, matching the IBTrACS USA_SSHS thresholds."""
    if wind is None:
        return -5
    if wind < 34:
        return -1
    if wind < 64:
        return 0
    if wind < 83:
        return 1
    if wind < 96:
        return 2
    if wind < 113:
        return 3
    if wind < 137:
        return 4
    return 5


def jma_quadrants(direction: float | None, long_r: float | None, short_r: float | None):
    """JMA reports one long and one short radius plus a direction code.

    Codes are 1=NE, 2=E, 3=SE, 4=S, 5=SW, 6=W, 7=NW, 8=N, 9=symmetric. The long
    radius points along the coded direction and the short radius points the
    opposite way, so a cosine blend recovers a radius for each quadrant centre.
    """
    if long_r is None or long_r <= 0:
        return None
    short_r = short_r if short_r and short_r > 0 else long_r
    if direction is None or int(direction) == 9 or int(direction) == 0:
        return [round(long_r, 1)] * 4
    code_to_bearing = {1: 45, 2: 90, 3: 135, 4: 180, 5: 225, 6: 270, 7: 315, 8: 0}
    axis = code_to_bearing.get(int(direction))
    if axis is None:
        return [round(long_r, 1)] * 4
    out = []
    for bearing in QUADRANT_BEARINGS:
        weight = (1 + math.cos(math.radians(bearing - axis))) / 2
        out.append(round(short_r + (long_r - short_r) * weight, 1))
    return out


def estimated_quadrants(wind: float | None):
    """Last-resort symmetric 34 kt radius when no agency reported wind radii.

    A crude linear growth with intensity. Tagged as `est` in the output so the
    page can draw it differently and say so.
    """
    if wind is None or wind < 34:
        return None
    radius = 20.0 + 0.9 * (wind - 34.0)
    return [round(min(radius, 180.0), 1)] * 4


def read_quadrants(row: dict, prefix: str):
    values = [num(row.get(f"{prefix}_{q}", "")) for q in ("NE", "SE", "SW", "NW")]
    if any(v is None or v < 0 for v in values):
        return None
    if all(v == 0 for v in values):
        return None
    return [round(v, 1) for v in values]


def build_point(row: dict) -> dict | None:
    lat = num(row.get("LAT", ""))
    lon = num(row.get("LON", ""))
    if lat is None or lon is None:
        return None

    wind = num(row.get("USA_WIND", "")) or num(row.get("TOKYO_WIND", ""))
    pres = num(row.get("USA_PRES", "")) or num(row.get("WMO_PRES", ""))

    sshs = num(row.get("USA_SSHS", ""))
    cat = int(sshs) if sshs is not None and sshs > -5 else category_from_wind(wind)

    r34 = read_quadrants(row, "USA_R34")
    source = "jtwc"
    if r34 is None:
        r34 = jma_quadrants(
            num(row.get("TOKYO_R30_DIR", "")),
            num(row.get("TOKYO_R30_LONG", "")),
            num(row.get("TOKYO_R30_SHORT", "")),
        )
        source = "jma"
    if r34 is None:
        r34 = estimated_quadrants(wind)
        source = "est"
    if r34 is None:
        source = "none"

    return {
        "time": row["ISO_TIME"].strip().replace(" ", "T")[:16] + "Z",
        "lat": round(lat, 2),
        "lon": round(lon, 2),
        "wind": int(wind) if wind is not None else None,
        "pres": int(pres) if pres is not None else None,
        "cat": cat,
        "r34": r34,
        "r50": read_quadrants(row, "USA_R50"),
        "r64": read_quadrants(row, "USA_R64"),
        "rmw": num(row.get("USA_RMW", "")),
        "radiiSource": source,
        "speed": num(row.get("STORM_SPEED", "")),
        "dir": num(row.get("STORM_DIR", "")),
    }


def iter_storms(csv_path: Path):
    """Yield (sid, name, season, points). Rows are grouped by SID in the file,
    so one storm is held in memory at a time."""
    with csv_path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        current_sid = None
        meta = ("", 0)
        points: list[dict] = []
        for row in reader:
            sid = (row.get("SID") or "").strip()
            if not sid or not (row.get("SEASON") or "").strip().isdigit():
                continue  # units row
            if sid != current_sid:
                if current_sid and points:
                    yield current_sid, meta[0], meta[1], points
                current_sid = sid
                meta = ((row.get("NAME") or "").strip(), int(row["SEASON"]))
                points = []
            point = build_point(row)
            if point:
                points.append(point)
        if current_sid and points:
            yield current_sid, meta[0], meta[1], points


def interpolate(a: dict, b: dict, t: float) -> tuple[float, float]:
    return (a["lat"] + (b["lat"] - a["lat"]) * t, a["lon"] + (b["lon"] - a["lon"]) * t)


def parse_time(value: str) -> datetime:
    return datetime.strptime(value, "%Y-%m-%dT%H:%MZ")


def analyse(points: list[dict], taiwan_ring: list[list[float]]) -> dict:
    """Everything the narrative claims about a storm, derived from its track."""
    winds = [p["wind"] for p in points if p["wind"] is not None]
    pressures = [p["pres"] for p in points if p["pres"] is not None]
    peak_wind = max(winds) if winds else None

    closest_km = float("inf")
    for point in points:
        if point_in_ring(point["lon"], point["lat"], taiwan_ring):
            closest_km = 0.0
            break
        for lon, lat in taiwan_ring:
            closest_km = min(closest_km, haversine_km(point["lat"], point["lon"], lat, lon))

    # Landfall: walk each segment at roughly hourly resolution so a fast mover
    # cannot step over the island between two six-hourly analyses.
    landfall = None
    for index in range(len(points) - 1):
        a, b = points[index], points[index + 1]
        steps = max(1, int((parse_time(b["time"]) - parse_time(a["time"])).total_seconds() // 3600))
        for step in range(steps + 1):
            lat, lon = interpolate(a, b, step / steps)
            if point_in_ring(lon, lat, taiwan_ring):
                landfall = {
                    "time": (parse_time(a["time"]) + timedelta(hours=step)).strftime("%Y-%m-%dT%H:%MZ"),
                    "lat": round(lat, 2),
                    "lon": round(lon, 2),
                    "wind": a["wind"],
                    "cat": a["cat"],
                    "index": index,
                }
                break
        if landfall:
            break

    # Exposure: hours during which any sample point sat inside the 34 kt field.
    # Weighted by the real gap between analyses, which is 3 h or 6 h.
    exposure_h = 0.0
    slowest = None
    for index, point in enumerate(points):
        if index < len(points) - 1:
            gap = (parse_time(points[index + 1]["time"]) - parse_time(point["time"])).total_seconds() / 3600
        else:
            gap = 0.0
        gap = min(gap, 6.0)

        near = any(
            haversine_km(point["lat"], point["lon"], lat, lon) <= 300
            for _, lat, lon in SAMPLE_POINTS
        )
        if near and point["speed"] is not None:
            slowest = point["speed"] if slowest is None else min(slowest, point["speed"])

        if not point["r34"] or point["radiiSource"] == "none":
            continue
        for _, lat, lon in SAMPLE_POINTS:
            distance = haversine_km(point["lat"], point["lon"], lat, lon)
            bearing = bearing_deg(point["lat"], point["lon"], lat, lon)
            reach = quadrant_radius_nmi(point["r34"], bearing) * KM_PER_NMI
            if distance <= reach:
                exposure_h += gap
                break

    sources = [p["radiiSource"] for p in points]
    measured = sum(1 for s in sources if s in ("jtwc", "jma"))

    return {
        "peakWind": peak_wind,
        "peakCat": category_from_wind(peak_wind),
        "minPres": min(pressures) if pressures else None,
        "closestKm": round(closest_km, 1) if closest_km < float("inf") else None,
        "landfall": landfall,
        "exposureHours": round(exposure_h, 1),
        "minSpeedKt": slowest,
        "radiiCoverage": round(measured / len(sources), 2) if sources else 0.0,
        "radiiPrimary": "jtwc" if sources.count("jtwc") > sources.count("jma") else "jma",
    }


def taiwan_ring_from_basemap(basemap: dict) -> list[list[float]]:
    """Largest ring tagged Taiwan - the main island, without the outlying groups."""
    best: list[list[float]] = []
    for feature in basemap["features"]:
        if feature["properties"]["name"] != "Taiwan":
            continue
        for polygon in feature["geometry"]["coordinates"]:
            ring = polygon[0]
            if len(ring) > len(best):
                best = ring
    return best


def map_window_slice(points: list[dict]) -> list[dict]:
    """Trim a track to its pass through the map window.

    Overview tracks are context, not subjects. Drawn in full they run from the
    open Pacific to Siberia and turn the scene into noise, so each one is cut
    to the span between entering and leaving the frame. Taking a single slice
    rather than filtering keeps the line continuous for storms that briefly
    step outside the box and come back.
    """
    west, south, east, north = MAP_BBOX
    inside = [
        i
        for i, p in enumerate(points)
        if west <= p["lon"] <= east and south <= p["lat"] <= north
    ]
    if not inside:
        return []
    return points[inside[0] : inside[-1] + 1]


def decimate(points: list[dict], step: int = 2) -> list[list[float]]:
    thinned = points[::step]
    if thinned and thinned[-1] is not points[-1]:
        thinned.append(points[-1])
    return [[round(p["lon"], 2), round(p["lat"], 2)] for p in thinned]


def stage_storms(taiwan_ring: list[list[float]]) -> None:
    print("Stage 1/2: storm tracks", flush=True)
    csv_path = download(IBTRACS_URL, RAW_DIR / "ibtracs.WP.csv", min_bytes=50_000_000)

    wanted = {(name, year) for name, year in FEATURED}
    featured: list[dict] = []
    overview: list[dict] = []
    scanned = 0

    for sid, name, season, points in iter_storms(csv_path):
        scanned += 1
        if season < OVERVIEW_SINCE:
            continue
        near = any(
            haversine_km(p["lat"], p["lon"], lat, lon) <= NEAR_KM
            for p in points
            for _, lat, lon in SAMPLE_POINTS
        )
        if not near:
            continue

        stats = analyse(points, taiwan_ring)
        visible = map_window_slice(points)
        if len(visible) > 1:
            overview.append(
                {
                    "id": sid,
                    "name": name.title() if name and name != "NOT_NAMED" else "Unnamed",
                    "year": season,
                    "peakCat": stats["peakCat"],
                    "hit": bool(stats["landfall"]),
                    "pts": decimate(visible),
                }
            )
        if (name, season) in wanted:
            featured.append(
                {
                    "id": sid,
                    "name": name.title(),
                    "year": season,
                    **stats,
                    "track": points,
                }
            )

    featured.sort(key=lambda s: (s["year"], s["name"]))
    overview.sort(key=lambda s: (s["year"], s["name"]))

    print(f"  scanned {scanned} WP storms, {len(overview)} came within {NEAR_KM:.0f} km", flush=True)
    for storm in featured:
        print(
            f"  {storm['name']} {storm['year']}: peak Cat {storm['peakCat']}, "
            f"{storm['exposureHours']} h exposure, "
            f"radii {storm['radiiCoverage']:.0%} {storm['radiiPrimary']}",
            flush=True,
        )
    missing = wanted - {(s["name"].upper(), s["year"]) for s in featured}
    if missing:
        print(f"  WARNING missing featured storms: {sorted(missing)}", flush=True)

    write_json(OUT_DIR / "storms.json", {"storms": featured})
    write_json(
        OUT_DIR / "overview.json",
        {
            "since": OVERVIEW_SINCE,
            "nearKm": NEAR_KM,
            "count": len(overview),
            "hits": sum(1 for s in overview if s["hit"]),
            "tracks": overview,
        },
    )


# --------------------------------------------------------------------------
# stage 3 - basemap
# --------------------------------------------------------------------------


def build_basemap() -> dict:
    print("Stage 3: basemap", flush=True)
    source = download(NE_URL, RAW_DIR / "ne_10m_countries.geojson", min_bytes=1_000_000)
    raw = json.loads(source.read_text(encoding="utf-8"))

    features = []
    for feature in raw["features"]:
        props = feature["properties"]
        name = props.get("NAME_EN") or props.get("NAME") or ""
        geometry = feature["geometry"]
        polygons = (
            geometry["coordinates"]
            if geometry["type"] == "MultiPolygon"
            else [geometry["coordinates"]]
        )

        kept = []
        for polygon in polygons:
            outer = clip_ring_to_bbox([list(pt) for pt in polygon[0]], MAP_BBOX)
            if len(outer) < 3:
                continue
            kept.append([[[round(x, 3), round(y, 3)] for x, y in outer]])
        if kept:
            features.append(
                {
                    "type": "Feature",
                    "properties": {"name": name},
                    "geometry": {"type": "MultiPolygon", "coordinates": kept},
                }
            )

    print(f"  kept {len(features)} landmasses inside {MAP_BBOX}", flush=True)
    return {"type": "FeatureCollection", "features": features}


# --------------------------------------------------------------------------
# stage 4 - terrain
# --------------------------------------------------------------------------


def fetch_elevations(locations: list[tuple[float, float]]) -> list[int]:
    body = json.dumps(
        {
            "locations": "|".join(f"{lat:.5f},{lon:.5f}" for lat, lon in locations),
            "interpolation": "bilinear",
            "nodata_value": 0,
        }
    ).encode("utf-8")
    request = urllib.request.Request(
        ELEVATION_URL,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        payload = json.load(response)
    if payload.get("status") != "OK":
        raise RuntimeError(f"elevation API: {payload.get('error', payload.get('status'))}")
    return [int(r["elevation"] or 0) for r in payload["results"]]


def stage_terrain() -> None:
    print("Stage 4: terrain", flush=True)
    west, south, east, north = TERRAIN_BBOX

    # Row 0 is the northern edge so the flat array is row-major top-to-bottom,
    # which is the order d3.contours expects.
    grid: list[tuple[float, float]] = []
    for row in range(TERRAIN_ROWS):
        lat = north - (north - south) * row / (TERRAIN_ROWS - 1)
        for col in range(TERRAIN_COLS):
            lon = west + (east - west) * col / (TERRAIN_COLS - 1)
            grid.append((lat, lon))

    values: list[int] = []
    batches = math.ceil(len(grid) / ELEVATION_BATCH)
    for index in range(batches):
        batch = grid[index * ELEVATION_BATCH : (index + 1) * ELEVATION_BATCH]
        for attempt in range(3):
            try:
                values.extend(fetch_elevations(batch))
                break
            except (urllib.error.URLError, RuntimeError, TimeoutError) as exc:
                if attempt == 2:
                    raise
                print(f"    retry {index + 1}/{batches}: {exc}", flush=True)
                time.sleep(5)
        if (index + 1) % 25 == 0 or index + 1 == batches:
            print(f"  [{index + 1}/{batches}] batches", flush=True)
        if index + 1 < batches:
            time.sleep(ELEVATION_DELAY_S)

    write_json(
        OUT_DIR / "terrain.json",
        {
            "bbox": list(TERRAIN_BBOX),
            "width": TERRAIN_COLS,
            "height": TERRAIN_ROWS,
            "max": max(values),
            "values": values,
        },
    )


# --------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="rebuild existing outputs")
    parser.add_argument(
        "--only",
        choices=("storms", "basemap", "terrain"),
        help="run a single stage",
    )
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    RAW_DIR.mkdir(parents=True, exist_ok=True)

    def should_run(stage: str, output: str) -> bool:
        if args.only:
            return args.only == stage
        if args.force:
            return True
        if (OUT_DIR / output).exists():
            print(f"Skipping {stage}: {output} exists (use --force)", flush=True)
            return False
        return True

    basemap_path = OUT_DIR / "basemap.json"
    if should_run("basemap", "basemap.json"):
        write_json(basemap_path, build_basemap())

    if should_run("storms", "storms.json"):
        if not basemap_path.exists():
            print("  basemap.json required for landfall tests; building it first", flush=True)
            write_json(basemap_path, build_basemap())
        basemap = json.loads(basemap_path.read_text(encoding="utf-8"))
        ring = taiwan_ring_from_basemap(basemap)
        if len(ring) < 3:
            print("ERROR: could not find the Taiwan ring in basemap.json", flush=True)
            return 1
        print(f"  Taiwan outline: {len(ring)} vertices", flush=True)
        stage_storms(ring)

    if should_run("terrain", "terrain.json"):
        stage_terrain()

    print("Done.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
