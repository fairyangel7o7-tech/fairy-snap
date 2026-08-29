# Claude Code Engineer Tee — print concepts

Unofficial concept artwork for a developer t-shirt. Original graphics only;
no Anthropic logo, wordmark or brand assets are reproduced. "Claude Code" is
referenced as a product name.

## Artboards

| File | Direction | Front | Back |
| --- | --- | --- | --- |
| `Main.dc.html` | 01 — Session | left-chest block cursor + `claude code` | READ / EDIT / TEST / SHIP ledger with a return-loop arrow |
| `Diff.dc.html` | 02 — Diff | a `TODO.md` hunk where four chores are replaced by one line | `ALWAYS READ THE DIFF.` |
| `Prompt.dc.html` | 03 — Prompt | oversized `$` + cursor block over a rule | nape mark only |

Each artboard has a `garment` tweak: **Vintage black**, **Natural**, **Slate**.
Ink is off-white (or near-black on Natural) plus one amber accent — two spot
colours, screen-print friendly. `canvas.json` holds the canvas layout.

Type: IBM Plex Mono (body/code) and Space Grotesk (display).

## Rebuilding the canvas

The `.dc.html` files and `canvas.json` are the sources; the published page is
generated from them by the `design` skill's seeder and is not committed:

```
node "<design skill base>/seed-canvas.mjs" \
  --template "<design skill base>/payload.template.html" \
  --out claude-code-engineer-tee.html \
  --title "Claude Code Engineer Tee" \
  --artboard Main.dc.html --artboard Diff.dc.html --artboard Prompt.dc.html \
  --canvas canvas.json
```
