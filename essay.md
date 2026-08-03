# Typhoons at Taiwan's Door — Narrative Visualization Essay

**URL:** https://dk9966.github.io/typhoon-taiwan/

---

## Messaging

**What is the message you are trying to communicate with the narrative visualization?**

Peak category is what forecast graphics lead with, but around Taiwan it is a poor guide to what the island actually receives. Damage follows the track, how long gale-force winds sit on the coast, and how slowly the storm crosses 3,000 m of mountain — not the strongest hour the storm ever reached, usually far out at sea.

The visualization argues this with one concrete inversion: Morakot peaked at Category 1 and delivered 75 hours of gale-force contact; Hinnamnor peaked at Category 5 and delivered none. Among the eight featured storms, ranking by peak category and ranking by exposure hours are nearly opposite.

---

## Narrative Structure

**Which structure was your narrative visualization designed to follow (martini glass, interactive slide show or drop-down story)? How does your narrative visualization follow that structure?**

Interactive slideshow. Four ordered scenes walk the viewer from regional context to a single slow landfall, then a head-to-head comparison, then free exploration. The viewer advances with Next/Back, scene dots, or arrow keys, but can interact within each step — hover tracks, scrub a timeline, click a storm to focus it.

Scene 4 is locked on the dot navigator until the viewer has reached it once through the guided path, so the open-ended tools do not replace the story. That matches the slideshow model: linear beats with permitted exploration at each beat, widening at the end.

---

## Visual Structure

**What visual structure is used for each scene? How does it ensure the viewer can understand the data and navigate the scene? How does it highlight to urge the viewer to focus on the important parts of the data in each scene? How does it help the viewer transition to other scenes, to understand how the data connects to the data in other scenes?**

Every scene shares one template: title and copy above, map left, side panel right, Saffir–Simpson legend on the map, interaction hint below. The map always shows the same basemap (ocean, land, optional terrain contours) so the viewer is never reorienting to a new chart type — only the zoom, storm layers, and annotations change.

Focus is controlled by what is drawn and what is muted. Scene 1 greys out bypass tracks and colours only landfalling storms. Scene 2 animates one track and parks the wind field over Taiwan. Scene 3 mutes the unfocused Category 5 and draws the other's wind field. Scene 4 adds a storm picker and layer toggles.

Transitions are handled by consistent layout and recurring elements: the same map projection family, the same legend, the same side-panel format listing storm stats. Scene dots and Back/Next mark progress. Each scene opens on its last narrative frame so annotations and wind fields are already in place — the viewer picks up where the prior scene left off rather than starting on an empty map.

---

## Scenes

**What are the scenes of your narrative visualization? How are the scenes ordered, and why?**

| # | Title | Role |
|---|-------|------|
| 1 | Taiwan sits in the doorway | 368 near-Taiwan tracks since 1980. Establishes the busy corridor and that only ~one in four storms cross the coast. |
| 2 | The weakest storm that mattered most | Morakot 2009. Shows a Category 1 landfall that stalled at walking speed and parked its gale field on the island. |
| 3 | Two Category 5s, two different countries | Soudelor vs Hinnamnor. Same peak category, opposite outcomes — one through the island, one turning north offshore. |
| 4 | Every storm, on your terms | All eight featured storms ranked by exposure hours. Lets the viewer test the thesis independently. |

Order is deliberate: corridor → counterexample → controlled comparison → open verification. Each step needs the prior one. You cannot understand Morakot without knowing how many storms miss Taiwan; you cannot judge the Category 5 pair without having seen that category alone does not predict contact.

---

## Annotations

**What template was followed for the annotations, and why that template? How are the annotations used to support the messaging? Do the annotations change within a single scene, and if so, how and why?**

One template throughout: `d3.annotationCallout` with title, wrapped label, left-aligned text, and a leader line to a geographic or track anchor. Offsets are clamped inside the map frame so notes survive resize and per-scene projection refits. Callouts were chosen because each note needs to point at a specific place on the map — a corridor, a landfall, a stalled position — while keeping the text readable beside the graphic.

Annotations are always visible, not hover-gated. Scene 1 has two fixed callouts (storm count, landfall count) reinforcing that Taiwan is a small target in a busy corridor. Scene 2 adds callouts progressively as Morakot reaches each anchor (peak, landfall, slowest crawl), tying each note to the moment it becomes true. Scene 3 places paired corner callouts comparing exposure hours and closest approach for the two Category 5s. Scene 4 uses the side-panel ranking and readout instead of map callouts so the map stays clear for exploration.

Within-scene change happens only in scene 2: the `upto` frame index filters which track-anchored annotations render, so scrubbing backward hides notes the storm has not yet reached.

---

## Parameters

**What are the parameters of the narrative visualization? What are the states of the narrative visualization? How are the parameters used to define the state and each scene?**

All state lives in one `state` object in `main.js`:

| Parameter | Purpose |
|-----------|---------|
| `sceneIndex` | Which of the four scenes is active |
| `stormName` | Selected storm in explore mode |
| `focusName` | Focused storm in compare mode |
| `frame` | Current position along the storm track |
| `playing` | Whether the animation timer is running |
| `showWindField`, `showSwath`, `showAllTracks`, `showTerrain` | Layer visibility |
| `hoverPoint` | Position under the cursor (drives readout) |
| `legendCat` | Highlighted category in the legend (scene 1 filter) |
| `hasReachedExplore` | Whether scene 4 has been unlocked |

Together these define every view: `sceneIndex` selects the scene config (mode, storms, playback); `stormName` and `focusName` select which data to draw; `frame` and `playing` control animation; layer booleans control what geometry appears; hover and legend parameters control emphasis without changing scenes.

`render()` reads `sceneIndex` and layer flags to rebuild the map, panel, and chrome. `renderFrame()` runs during playback and only redraws storm layers and readouts. `sceneFit()` and `activeStorm()` derive map bounds and data from the current scene and selection parameters.

---

## Triggers

**What are the triggers that connect user actions to changes of state in the narrative visualization? What affordances are provided to the user to communicate to them what options are available to them in the narrative visualization?**

| Action | Parameter change | Effect |
|--------|-----------------|--------|
| Next / Back / scene dots / ← → | `sceneIndex` | Full `render()`; scene 4 dot disabled until first visit |
| Play / Pause | `playing` | Starts or stops `d3.interval` timer |
| Timeline scrub | `frame` | `renderFrame()` |
| Legend bin hover (scene 1) | `legendCat` | Filters overview tracks by peak category |
| Track / position hover | tooltip; `hoverPoint` in playback scenes | Tooltip popup; readout update |
| Panel storm click (scene 3) | `focusName` | Brings one wind field forward, mutes the other |
| Storm chips (scene 4) | `stormName`, `frame` | Switches storm and resets to guided frame |
| Layer toggles (scene 4) | layer booleans | Rebuilds visible layers |
| Reset (scene 4) | defaults for storm and layers | Returns to Morakot with default layers |

Affordances: scene label ("Scene N of 4"), per-scene hint line ("Press Play…", "Click either storm…"), disabled Back on scene 1, disabled scene-4 dot until unlocked, playback bar only when a timeline exists, explore bar only in scene 4, and `aria-label` on navigation and playback controls.
