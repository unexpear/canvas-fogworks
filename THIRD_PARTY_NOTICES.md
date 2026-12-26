# Third-party notices

This file records work by others that Canvas Fogworks draws on, and the terms it comes under. It exists so
credit is a standing practice rather than something remembered at release time.

**Nothing listed here has had its source code copied into `src/`.** Everything in this project is
written from measured files and published specifications. The distinction matters: a file format is
not copyrightable and an implementation is, so reading a `.tmx` and writing a reader from what the
bytes say carries no obligation, while pasting someone's parser does.

If that ever changes — if code is taken from any project below — its full copyright notice and
licence text must be reproduced here, verbatim, before the change ships. That is the whole of the
MIT obligation and it is not onerous.

---

## Tiled Map Editor — GPL v2.0

Copyright Thorbjørn Lindeijer and contributors. <https://www.mapeditor.org/>

Canvas Fogworks reads `.tmx` and `.tsx` files. **The reader was written from the file format**, by measuring the
20 maps and 13 tilesets in a real asset pack — which is how the image-collection tilesets, the
single-quoted attributes and the `<tileoffset>` were found at all.

**This one is not permissive.** GPL v2 is share-alike: distributing modified or unmodified Tiled
source obliges the distributor to the same terms. Taking code from Tiled would therefore oblige Canvas Fogworks
to GPL. We have not, and should not without deciding that deliberately.

## Pixelorama — MIT (code)

Copyright Orama Interactive and contributors. <https://github.com/Orama-Interactive/Pixelorama>

Used as a **specification for the pixel-art feature set**, not as a source of code. Its shipped data
was measured to learn three things Canvas Fogworks' brush model lacked: that a brush is an image stamp rather
than a shape, that brushes are not necessarily square, and that a `~` filename prefix denotes random
variants of one brush. Its palette files were measured to learn that a palette carries a grid
layout, not merely a list of colours.

The project states MIT for its code. **No separate licence is stated for its bundled brushes and
palettes**, so those files are treated as unlicensed for redistribution: the FORMAT is the finding,
and none of the data is shipped.

## Material Maker — MIT (code), CC0 (assets)

Copyright RodZilla and contributors. <https://github.com/RodZill4/material-maker>

Its node graphs were read to check Canvas Fogworks' gaussian blur against another implementation. Two design
choices were independently confirmed — separable per-axis passes, and normalising by the accumulated
weight sum rather than an analytic constant.

**One genuinely useful fact came from it**: its blur loops a fixed `-50..50` regardless of sigma,
which is not a shortcut but a GLSL ES 1.00 constraint showing through — a uniform cannot bound a
loop. That constraint was then **verified independently in Canvas Fogworks' own renderer** rather than taken on
trust, and it determined the shape of `BLUR_MAX_TAPS`.

Assets are CC0, i.e. public domain. Attribution is not required for them; it is given anyway.

## Kenney asset packs — CC0

<https://kenney.nl/>

The `freeassets` tree is a local-only corpus for development examples, importer measurements and
manual tests. It is gitignored and excluded from source control and releases because licences vary:
some packs require credit and some permit product use while restricting standalone redistribution.
Each pack's own local licence/readme remains authoritative for use in a game. A 2026-09-02 audit
removed a legacy 469-file, ~132 MB subset from the current tree; existing Git history is retained by
the project owner's decision. See [docs/ASSET-INVENTORY.md](docs/ASSET-INVENTORY.md).

Every reader in `core/import` was verified against the broader local corpus, and most of the faults
found this way — interleaved glTF vertex data, OBJ's three index streams, non-unit normals in 206
files, tilesets declaring no `columns` — were found because real files disagreed with the spec.

## Files vendored into this repository

The fixtures below are the deliberately selected, provenance-checked third-party files tracked in
the current tree.

`test-fixtures/tiled/` holds **five unmodified Tiled map and tileset files** (about 43 KB of XML)
from packs by **Kenney** (<https://kenney.nl>), each released under **Creative Commons Zero
(CC0 1.0)** — <http://creativecommons.org/publicdomain/zero/1.0/>. Every pack ships its own
`License.txt` stating this, and each was read before the file was copied.

Two further fixtures — `object-only.tmx` and `object-only-tiles.tsx` — are the **sticker-knight**
example that ships with Tiled, by **@ponywolf** and, per its own README, *"released to the public
domain"* (<http://opengameart.org/content/sticker-knight-platformer>). Tiled's other bundled
examples are **not** vendored: `COPYING.txt` licenses Tiled's source directories but says nothing
about the example DATA, and `desert.tsx` draws on The Mana World art, so their status is unclear.
Where one of those was needed, its structure was mirrored in synthetic XML instead.

They are test fixtures, not assets the product uses: the reader is pure text parsing, so the
referenced PNGs are deliberately absent. They exist because a fixture invented to match a reader
proves only that the reader matches the fixture. Provenance per file is in
`test-fixtures/tiled/README.md`.

## meshoptimizer 0.25.0 — MIT

The desktop editor and command-line exporter use the WebAssembly simplifier from
[meshoptimizer](https://github.com/zeux/meshoptimizer) to reduce triangles when
a game export preset requests it. Games use the resulting meshes directly.

```
MIT License

Copyright (c) 2016-2025 Arseny Kapoulkine

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## resedit and pe-library

The editor bundles these libraries to set the icon and version of an unsigned Windows game. Both use the following license.

```text
MIT License

Copyright (c) 2018 jet

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## NSIS

The Windows editor includes the Nullsoft Scriptable Install System compiler,
zlib installer stubs, System plug-in and default icons supplied by electron-builder.
Copyright © 1999–2018 Contributors. The packaged editor includes the original
license text at `resources/game-installer/COPYING`. Game installers use the
zlib compressor.
