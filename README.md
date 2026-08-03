# The Mountains Decide — Typhoons and Taiwan

Interactive slideshow (then free explore) narrative visualization for CS416.
Guided scenes walk from the whole 1980–2024 storm corridor down to two
individual typhoons; the last scene unlocks a storm picker, a timeline and
layer toggles.

**Message:** Around Taiwan, damage is set by where the track goes and how
slowly the storm moves against the mountains, not by the category number on
the graphic.

**Nuance:** Peak category describes the strongest hour of a storm's life,
usually far out at sea. Hours of gale-force wind over Taiwan describes what the
island received. Among the eight featured storms the two rankings are close to
inverted: Morakot peaked at Category 1 and delivered 75 hours; Hinnamnor peaked
at Category 5 and delivered none.

## Layout

```
typhoon-taiwan/
  README.md
  data-prep/
    prepare_data.py       # stdlib only; four stages, cached raw downloads
    requirements.txt
    raw/                  # gitignored download cache
  client/                 # static site (github.io root)
    index.html
    styles.css
    main.js               # state, SCENES, render pipeline, triggers
    lib/
      geo.js              # haversine, geodesic destination, wind-field rings
      scale.js            # Saffir-Simpson colours, labels, formatters
      stage.js            # projection, ocean, land, terrain
      storm.js            # track, dots, wind field, swath, glyph, landfall
      annotate.js         # shared d3-annotation callout template
    vendor/               # d3 v7, d3-annotation
    data/
      storms.json         # 8 featured storms, full 3-hourly detail
      overview.json       # 368 near-Taiwan tracks since 1980
      basemap.json        # Natural Earth 10m, clipped to the map window
      terrain.json        # SRTM 90 m elevation grid over Taiwan
```

Two deliberate departures from the sibling projects:

- **`lib/` split.** This one carries real geometry (geodesic quadrant wind
  fields, contour reprojection) plus an animation loop. In one file that runs
  past 1,100 lines. Plain ES modules, no bundler.
- **No `topojson-client`.** The prep script emits already-clipped GeoJSON, so
  there is nothing to decode.

## Run locally

```bash
cd client
python3 -m http.server 8769
# open http://127.0.0.1:8769
```

## Narrative structure (interactive slideshow → explore)

| Scene | Focus | Interaction |
|---|---|---|
| 1 Taiwan sits in the doorway | 368 tracks, 1980–2024 | Hover any track for name, year, peak; hover a legend bin to pick out that peak category |
| 2 The weakest storm that mattered most | Morakot 2009 | Play/pause, timeline scrub, hover positions |
| 3 Two Category 5s, two different countries | Soudelor 2015 vs Hinnamnor 2022 | Click either storm to bring its wind field forward |
| 4 Every storm, on your terms | All eight featured storms | Storm picker, timeline, four layer toggles, hover |

Scenes 1–3 are guided (Next/Back, scene dots, arrow keys); scene 4 stays locked
until the guided run has been seen once. Annotations are always visible rather
than hover-gated. In scene 2 they appear progressively as the storm reaches
each anchor, so the notes change *within* the scene as well as between scenes.

Each scene opens on its last narrative beat rather than at the end of the
track, because these storms run on for days past Taiwan — Hinnamnor's ends at
62° N — and the final frame would otherwise be an empty map.

## Parameters and triggers

Parameters live in `state` in `main.js`: `sceneIndex`, `stormName`,
`focusName`, `frame`, `playing`, `showWindField`, `showSwath`, `showAllTracks`,
`showTerrain`, `hoverPoint`, `legendCat`, `exploreUnlocked`,
`hasReachedExplore`.

Triggers (Next/Back, scene dots, left/right arrows, play/pause, timeline
`input`, storm chips, layer toggles, panel focus buttons, legend bin hover,
track and position hover, reset) mutate `state` and call `render()`. Playback takes the cheaper
path, `renderFrame()`, which redraws only the storm layers and the readouts —
rebuilding the terrain contours sixty times a second would not keep up.

Annotations use one `d3.annotationCallout` template. They are anchored by track
index or by lon/lat and resolved to pixels at draw time, and their offsets are
clamped to the frame so a note cannot slide off the map when the projection is
refitted or the window resizes.

## Rebuild the data

```bash
cd data-prep
python3 prepare_data.py            # all stages, keeps existing outputs
python3 prepare_data.py --force    # rebuild everything
python3 prepare_data.py --only terrain
```

Standard library only; no virtualenv needed. The first run downloads ~130 MB
into `data-prep/raw/` and caches it. Stages:

1. **Tracks** — stream the IBTrACS western North Pacific CSV, keep storms that
   came within 400 km of Taiwan, and build per-storm statistics.
2. **Statistics** — peak wind and category, minimum pressure, landfall by
   ray-casting against the Taiwan outline, closest approach, slowest
   translation speed near the island, and exposure hours.
3. **Basemap** — Sutherland-Hodgman clip of Natural Earth 10m countries to the
   map window. A rectangle is convex, so the clip is exact.
4. **Terrain** — a 96 × 157 grid over Taiwan sampled from SRTM 90 m through the
   Open Topo Data API, batched 100 per request at 1 request/second (~150 calls,
   about three minutes), written as a flat elevation array plus grid dimensions.

Total client payload is about 470 KB.

## Deploy (github.io)

Publish the contents of `client/` (or point Pages at `/client`). Write the
course essay separately for submission.

## Data notes

- **Tracks:** NOAA IBTrACS v04r01, western North Pacific basin. Positions,
  winds, pressures, quadrant wind radii and translation speeds are as reported;
  every derived number on the page is computed in `prepare_data.py`, not quoted
  from an article.
- **Exposure hours** is the time any of five sample points spread across Taiwan
  (Taipei, Taichung, Hualien, Kaohsiung, Hengchun) sat inside the 34 kt wind
  field, weighted by the real gap between analyses. It is a defined measure of
  contact, not an official statistic.
- **Wind radii** come from JTWC quadrant values where available. Where they are
  missing the script falls back to JMA's 30 kt long/short radii, converted to
  four quadrants through the reported direction code, and failing that to a
  symmetric radius estimated from wind speed. Every position records which
  source was used, the readout states it, and estimated fields are drawn with a
  dashed outline. All eight featured storms have 61–82% direct JTWC coverage.
- **Quadrant blending:** the source gives one radius per 90° quadrant, which
  drawn literally is four hard steps. The page blends between adjacent quadrant
  centres for a smooth outline and never exceeds a reported maximum. The
  exposure statistic uses the same blend, so the number and the shape agree.
- **Wind fields are geodesic**, built in lon/lat and then projected, so they
  distort correctly with the map rather than being drawn as flat circles.
- **Terrain:** SRTM 90 m via Open Topo Data. The grid peaks at 3,655 m, a little
  under Yushan's 3,952 m, because a 96 × 157 grid steps over the summits.
- **Coastlines:** Natural Earth 1:10m. One source for the whole map, so there
  is no resolution mismatch between Taiwan and the regional coast.
- **Landfall** is a point-in-polygon test against the Taiwan outline, walked at
  roughly hourly steps between analyses so a fast mover cannot step over the
  island. IBTrACS `DIST2LAND` is unusable here because it measures distance to
  any land, including mainland China.
