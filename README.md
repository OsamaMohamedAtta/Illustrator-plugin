# FabricNest (test version 0.1)

A panel for Adobe Illustrator that arranges pieces on fabric or sheet material with exact spacing and as little waste as possible.

> The name is a placeholder. Version 0.1 is free, has no licence check and makes no network connections.

## Try it without Illustrator

Open `extension/index.html` in Chrome or Edge, pick a sample and click **Arrange pieces**.

## Install

Needs Illustrator 2021 (25.0) or newer. Download the whole project (Code > Download ZIP), unzip it, and close Illustrator.

- **Windows:** double-click `install/install-windows.bat`.
- **Mac:** open Terminal, type `bash ` (with a space), drag `install/install-mac.command` into the window and press Return.

Start Illustrator and open **Window > Extensions > FabricNest** (in some versions **Extensions (Legacy)**).

The test version is not signed, so the installer turns on Adobe's `PlayerDebugMode` setting for your user account. This lets Adobe apps load any unsigned panel. A signed release will not need it.

If the panel is missing, restart the computer once. If it stays blank, restart Illustrator.

To update, close Illustrator and run the installer again. The version is shown at the bottom of the panel.

## Use

1. Select all pieces and click **Load selection**. Artwork, seam allowance and notches that lie on a piece stay with it, even on different layers. Pieces that overlap each other stay separate. If the list is not right, change **Detect pieces**. Set quantities, and tick **Never rotate** where needed.
2. Set the fabric: a **Roll** (fixed width, any length) or a **Fixed sheet** (more sheets are added when needed), spacing and edge margin.
3. Choose the layout and click **Arrange pieces**. The best layout so far is shown live; more time usually saves more fabric. **Rows** has far fewer possibilities, so it stops early once nothing better turns up.
4. Click **Place in Illustrator**.

| Option | Effect |
| --- | --- |
| Outline / Rectangle / Rows | Interlock real outlines / use bounding boxes / tidy rows, or columns when horizontal |
| Direction | Vertical fills top to bottom, Horizontal fills side to side. On a roll it also sets which way the length runs |
| Start corner | Where packing begins |
| Rotation | None, 180° (keeps the grain line), 90°, 45°, 30° or 15° steps |
| Place small pieces inside holes | Uses the inside of rings and cut-outs |
| Include stroke width | Measures spacing from the edge of the stroke, not the path |
| Output | New artboard, new document, or move the originals on the active artboard |

## Precision

- Straight outlines are used exactly. Curves are approximated from the outside, within about 0.3 mm per piece, so curved pieces may sit slightly further apart than requested but not closer.
- Before placing, a separate check measures the distance between all neighbouring pieces and the margins (tolerance 0.02 mm). A layout that fails cannot be placed.

## Known limits

- Convert text to outlines (Type > Create Outlines) first. Text, images, symbols and meshes are treated as rectangles. Live effects such as drop shadows are ignored.
- Automatic detection keeps overlapping pieces apart best when each piece is grouped. An ungrouped piece lying entirely on a larger one looks like artwork: use **Detect pieces > One per object**, or move it.
- A group is always one piece, except when a single group contains the whole selection and its contents are clearly apart.
- A normal Illustrator canvas is about 5.7 m. For longer rolls use a Large Canvas document with the **New artboard** output.
- If you change or move the artwork after loading it, load it again.

## Development

```
npm run build   # after changing geometry.js, engine.js or worker.js
npm test        # needs Node 20+; no packages to install
```

| File | Role |
| --- | --- |
| `extension/js/engine.js` | Nesting engine; the header explains the method |
| `extension/js/geometry.js` | Curves, piece detection, offsets |
| `extension/js/verify.js` | Independent layout check |
| `extension/js/main.js` | Panel UI |
| `extension/jsx/host.jsx` | Reads from and writes to Illustrator |
| `extension/lib/` | Clipper (Boost licence), earcut (ISC licence) |

`tests/host.test.js` runs the Illustrator script against a simulation, so changes to `host.jsx` still need a check in Illustrator itself.
