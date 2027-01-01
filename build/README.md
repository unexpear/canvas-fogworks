# Canvas Fogworks application icon

`icon.svg` is the editable geometric mark created for this project: an open canvas frame, a dimensional corner and fog bands. It uses only vector shapes, with no fonts, downloaded artwork or local third-party asset packs.

The Windows build explicitly selects this SVG. The installed electron-builder converts it into a multi-size ICO and embeds it in the executable/installer. The verified conversion contains 16, 24, 32, 48, 64, 128 and 256-pixel representations. Generated conversions live under ignored release output; the SVG is the source of truth.

The Linux packages use the same SVG for desktop integration. Windows builds run `afterPack.cjs` to clear Electron’s default company name before electron-builder applies the app icon and version. Local packages default to unsigned builds without personal publisher information. Tag releases support [signed build provenance, Windows Authenticode and Linux OpenPGP](../docs/RELEASING.md#configure-editor-signing).

See [Publishing Canvas Fogworks](../docs/RELEASING.md) for the version tag and test workflow.
