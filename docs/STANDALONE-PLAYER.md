# Standalone games for browsers, Windows and Linux

Schema 93 [prefab placements](PRODUCTION-WORK.md#build-a-linked-prefab) reach the
player as ordinary authored nodes. The exporter omits the template library and includes
3D dependencies used by live nodes. Hidden spawn roots and their descendants
travel with the game. The offline player reconstructs their runtime copies from ordered
progress records without reading scene source files. The package format is unchanged.

<!-- describes: src/runtime/rollbackOrder.js, src/runtime/RolloutMonitor.ts, src/player3d/StartupReports.ts, scripts/game-monitor.js, scripts/game-monitor.test.js, src/runtime/GameFeed.ts, src/runtime/GamePatch.ts, src/player3d/AutomaticUpdates.ts, src/player3d/PatchSource.ts, src/electron/updateKeys.js, scripts/game-update-key.js, src/runtime/GameUpdate.ts, src/runtime/GameProvenance.ts, src/electron/GameUpdateExport.ts, src/player3d/DesktopUpdates.ts, scripts/smoke-desktop-update.js, src/electron/GameInstaller.ts, build/gameInstallerTools.cjs, src/electron/SaveCompatibility.ts, src/core/export/PlayerBranding.ts, src/electron/DesktopExport.ts, src/electron/GameBranding.ts, src/electron/GamePackager.ts, src/player, scripts/smoke-desktop.js, src/core/export/ExportPresets.ts, src/app/ExportPresetPanel.tsx, src/electron/GameAssetCook.ts, src/electron/GamePackageExport.ts, src/player3d, src/runtime/PackageProfile.ts, src/app/ElectronAPI.ts, scripts/package-game.js, scripts/playerExeEvidence.js, scripts/check-player-exe-evidence.js, scripts/packageSignature.js, scripts/check-package-signature.js, scripts/check-world-partition.js, scripts/smoke-player.js, scripts/smoke-player-blockout.js, scripts/smoke-player-acceptance.js, scripts/smoke-player-startup.js, package.json, src/player3d/UpdateChannels.ts, src/electron/GamePublishing.ts, src/electron/GameUpdatePublish.ts, scripts/publish-game.js, src/core/export/GameRollout.ts, src/player3d/UpdateTrial.ts, src/player3d/updateMenu.js, src/app/GameUpdatePanel.tsx -->
<!-- Reviewed 2026-12-19. Version tags now package the editor. Standalone game packaging and its Windows acceptance requirements are unchanged. -->
<!-- re-read 2026-10-20: the 3D player draws schema 91 fog, particle emitters and light strings through the same buildFrame3D and emitWebGL3D path as the editor. Package version 1 and the EXE evidence gate are unchanged. F1 stays open. -->
<!-- re-read 2026-10-04: the editor can author save migrations on the document. Provenance stamps null publisher, signature and certificate. check:package-signature fail-closes when any of those are missing. --world-partition attaches a caller-supplied cell table after --stream. The packaged player does not page those cells from the camera. Package version 1 and the EXE evidence gate are unchanged. F1 stays open. -->
<!-- re-read 2026-10-02: package.json records test:progress-crash. The desktop slot may read package-declared predecessor hashes.
     --stream writes buffer/image/HDR chunks beside the player. Models, fonts, embedded cues and
     screen-space text stay on their existing paths. check:player-exe-evidence scores a clean-machine
     record and does not sign or launch the EXE. -->
<!-- re-read 2026-09-28: package.json also records authoring benchmarks and smoke:crash-relaunch.
     readRecovery can decline or preserve a snapshot. 3D export packages custom fonts, diagnostics and unsigned provenance. -->

Implemented 2026-09-12 as bounded Q03–Q05 work in the [engine roadmap](ENGINE-ROADMAP.md).
This delivers a real offline host for the existing 3D runtime, not Unreal-level feature parity
or a completed F1 clean-machine release gate. The initial slice retained schema 78; the subsequent
[gameplay foundations](GAMEPLAY-FOUNDATIONS.md) use schema 79. App version remains 0.0.5.

## Export from the editor

[Logic](BEHAVIOR-GRAPHS.md#build-your-first-graph) writes ordinary behavior graphs
that run in the exported 3D game. Node positions and test runs stay in the editor.
Check input, collisions and spawned actors in Play before exporting.

Save the project and open **Folders → Export**. Choose a **Game export preset**
and click **Export offline 3D game (HTML)…**. Use a folder without an existing
`game-3d.html`. Open the resulting file in a modern Chromium browser. It includes
the game and its assets. Both HTML export buttons produce self-contained games
regardless of the streaming setting.

To [export a branded desktop game](PRODUCTION-WORK.md#brand-and-export-a-desktop-game),
choose **Original assets** or the matching host target. The editor packages 2D or
3D games from the installed Windows or Linux runtime without a download. Choose
a parent directory. For example, **Copper Sky** produces
`copper-sky-3d-linux-x64/copper-sky` or `copper-sky-3d-windows-x64/Copper Sky.exe`.
Keep the entire folder together. The editor writes player code and game data under
`resources/app`. The command-line workflow below uses a separate staging layout.

The entry uses the current editor document, including unsaved edits. Linked levels use their
saved files. Cyclic return links resolve to the current entry, not an older disk snapshot.
The 2D HTML player shares the Controls panel. SVG, PNG and Tiled exports are separate.

Only declared 3D asset records, glTF/GLB buffer/image dependencies, HDR environments, ordinary
scene images and reachable typed level links are collected. Unreferenced folders are not scanned.
Local ordinary images are embedded as PNG/JPEG/WebP/GIF; external URLs and unsupported formats
fail. Source reads are bounded and confined to each level's directory, including real-path
junction checks. Case aliases that refer to different files are refused rather than merged.
Concurrent edits/replacement of source folders are not a supported export workflow.

The exporter applies the [v1 package limits](GAME-PACKAGE.md#limits) and validates the complete
manifest with the independent reader before writing. Source files are never modified.
The native HTML write uses exclusive creation; a disk/write failure can leave an incomplete new
export, which should not be distributed. No existing file is overwritten. Validation currently
runs synchronously in bounded portions; background-worker validation remains future performance work.

## Share export presets

In **Folders → Export**, open **Preset settings** to [cook assets and save export presets](PRODUCTION-WORK.md#cook-assets-and-save-export-presets).
**Save as new** keeps a named preset on this device. Use **Export JSON** to share
the current settings with a teammate or a build runner. **Import JSON…** adds a
copy and gives it a unique name if necessary.

The command-line packager accepts a built-in name or a path to one preset file.
With Node 24 and the locked dependencies installed, run each command from the
repository. Save the project first and choose a new output directory for each build.

```sh
npm run package:game -- reference-projects/animated-3d.vde demo-web --preset web
npm run package:game -- reference-projects/animated-3d.vde demo-custom --preset "Fogworks-Compact.json" --inline --no-cache
```

Built-in presets enable caching and keep game data inline by default.

| `--preset` | Asset preparation | Longest 3D texture side |
|---|---|---|
| `source` or omitted | Keep original assets | Unchanged |
| `web` | Maximum PNG compression and model optimization | 1024 px |
| `windows` | Balanced PNG compression and model optimization | 4096 px |
| `linux` | Fast PNG compression and model optimization | 2048 px |

An example `Fogworks-Compact.json` uses the Linux target with a smaller texture budget.

```json
{
  "format": "canvas-fogworks-export-preset",
  "version": 1,
  "name": "Compact",
  "cache": true,
  "stream": true,
  "installer": false,
  "branding": { "title": "Copper Sky", "version": "1.2.0" },
  "cook": {
    "target": "linux", "maxTextureSize": 512, "optimize": true,
    "textureCompression": "bc3", "meshRatio": 50, "autoLod": true
  }
}
```

Files are UTF-8 JSON up to 8 KiB plus an optional `branding.icon` containing up to
384 KiB of base64 text. Use a 256×256, 8-bit RGB or RGBA PNG without a data URL prefix.
The editor converts your icon when you select it. Preset names and game titles are
limited to 64 characters. The title must be a portable filename. Each numeric part
of the version ranges from 0 to 65535. Game titles appear in the window, page and
player header. The icon supplies the favicon and desktop window icon. Windows also
uses the game icon and version in the executable. Branding leaves the manifest
hash and player progress identity intact.

`textureCompression` accepts `"none"` (default), `"bc1"`, `"bc3"` or `"etc1"`. `meshRatio`
accepts 100 (default), 75, 50 or 25 percent of triangles to keep for the near mesh.
`autoLod` defaults to false. Enable it for up to two lighter meshes at smaller screen sizes.
The optional `cook.lodLevels` array sets triangle percentages, allowed errors and
switch diameters. See [3D asset cooking](3D-FOUNDATION.md#asset-cooking-for-games) for an example and eligibility.

Omit `cook` to keep original assets. Set `maxTextureSize` to 0 for full size or
choose 512, 1024, 2048 or 4096. Turning off `optimize` leaves the size limit active.
The parser rejects unknown fields. Supply paths for fonts, output and cache storage
on the command line. Explicit `--stream` or `--inline` and `--cache` or `--no-cache`
override the preset in either argument order.

## Check a game update

Use [Check save compatibility…](GAMEPLAY-FOUNDATIONS.md#checking-save-compatibility)
in **Folders → Export** or pass one `--check-save FILE` per fixture to the 3D CLI.
The check uses the final manifest after cooking, streaming and world partition
settings. An incompatible file stops the build before it writes game files.

```sh
npm run package:game -- game.vde next-build --preset linux --stream --check-save previous/app/game.html --check-save previous-save.json
```

A previous game HTML, `.cfupdate` or `game.cfgame.json` checks identity, migration coverage,
level keys and player IDs. Provenance alone supplies a claimed build ID. Check
real save JSON to verify that active and visited levels can restore. Preserve
the HTML or manifest with each release for future comparisons.

## Desktop game updates and rollback

Windows and Linux games can apply a local `.cfupdate` or `.cfpatch` through
**Game → Install update…**. Both 2D and 3D players can also download
[signed updates](#automatic-game-updates). Start with a new desktop build to
enable automatic checks, patch support or new engine features in older games.
Games without an update feed make no update requests.

The `.cfupdate` contains the full game data and assets, including embedded fonts and
3D stream chunks. The installed player supplies the executable, scripts and
app icon. Ship a new full build for engine changes, new player capabilities
or changes to that packaging. Updates have a 128 MiB file limit and use the
existing package and streaming limits. Opening a local file bypasses the feed
signature. Use only local files from a trusted source. Their checksums can
detect damage but cannot establish who made them.

### Create an update

1. Keep a copy of the previous game HTML, 3D manifest, provenance file or
   `.cfupdate`. You can also use **Game → Copy game ID** in the installed game.
   Keep separate records if cooking produces different game IDs for each target.
2. Change the game content. In **Folders → Export → Preset settings** use the
   same **Custom game branding** title and a higher version, such as `1.2.0`
   after `1.1.0`. A version change alone leaves the game ID unchanged and
   cannot produce a content update.
3. If players should keep their progress, add the previous ID and supported
   save versions under **Save migrations**. [Test a real save](GAMEPLAY-FOUNDATIONS.md#checking-save-compatibility)
   with the same export settings before distributing an update.
4. In **Folders → Export → Desktop game update** choose the player mode.
   Paste the previous game ID or leave the field blank to select a file.
   Click **Export game update…**, choose the output folder and, if requested,
   select the previous build. Choose the matching private key when the preset
   has a feed. Make one update per starting ID.

### Incremental patches

Leave **Include incremental patch** on and select the previous HTML with its
original `streams` folder, or the previous full `.cfupdate`. The exporter
includes a `.cfpatch` alongside the full file when the patch saves space.
It reconstructs the complete update using unchanged bytes from the **exact**
installed build. Retain the full file for recovery and the next export.
A game ID or 3D manifest alone produces only a full update. If you no longer
have the previous stream files, clear the patch option or pass `--full-only`.

For a 3D game the CLI adds the update beside the normal build outputs. Supply
a preset with branding such as the [example above](#share-export-presets).
`--update-from` accepts a previous file or the full lowercase game ID.

```sh
npm run package:game -- game.vde build-1.2 --preset Fogworks-Compact.json --update-from build-1.1/app/game.html --check-save player-save.json
```

### Automatic game updates

1. Before distributing the first desktop build, open **Folders → Export →
   Preset settings → Custom game branding**. Enable **Automatic game updates**.
   Give this game its own HTTPS directory, for example
   `https://downloads.example.org/copper/`. Use direct URLs without credentials,
   redirects, query strings or fragments.
2. Choose **Create key…** or **Use existing key…**. Back up the private
   Ed25519 `.cfkey` outside your source tree and distribution folders. The
   preset and player carry the public verification key. Save the preset and
   export the desktop game. Replacing the URL or public key requires a new
   desktop build. Choose [update channels](#update-channels) before shipping.
3. For each release, [create an update](#create-an-update) with that same
   title, URL and key. [Publish automatically](#publish-signed-updates) or put
   the `.cfupdate` and any `.cfpatch` in the selected channel's HTTPS
   directory, keeping their filenames. Publish the signed
   `<mode>-<previous-game-id>.json` **last**. Keep older files available so
   players can advance through successive releases. The server should return
   HTTP 404 for a missing announcement. Never upload a private key.
4. Start a copy of the previous build. Check the **Game** menu for the
   ready message, restart and verify the new version and progress. Test a
   rollback before announcing the release.

For CLI use, create the key once. Copy the printed public value into
`branding.updates.publicKey` and set `branding.updates.url` in the preset.
The `public` command prints the same value from an existing key.

```sh
npm run game:key -- create /private/copper.cfkey
npm run game:key -- public /private/copper.cfkey
npm run package:game -- game.vde build-1.2 --preset copper.json --update-from build-1.1/app/game.html --sign-key /private/copper.cfkey
```

The native player checks once per launch in the background. It verifies the
announcement for the installed build, then tries the smaller patch first. If
the patch is missing or invalid, it can fetch the full file from that same
signed announcement. A failed check leaves the game playable. A successful
check queues the verified content locally. The running game stays open.

On the next launch, the player rechecks the queued content even offline. If
it cannot confirm that existing progress will carry over, the current version
stays active. Use **Game → Install downloaded update…** to review the warning.
Otherwise, activation waits for the new game's first frame. **Game → Automatic
updates** pauses background checks and discards pending downloads. **Game →
Check for updates…** lets players request an update and confirm a switch.

### Update channels

For a new feed, **Named update channels** starts with `stable`. Enter
`stable,beta` under **Available channels** to let players try previews.
**Update channel** sets the starting channel for desktop builds and the
destination for updates. Use one name to lock a build to a single channel.
Existing presets with this option off keep their original URL and saves.

For example, a preset with `branding.updates.url` set to
`https://downloads.example.org/copper/` can also set `channel` to `"stable"`
and `channels` to `["stable","beta"]` inside `branding.updates`. A release
for `beta` goes to `https://downloads.example.org/copper/beta/`. Keep the
channel out of the base URL. Its name is part of the signed announcement.

In the desktop game, save first, choose **Game → Update channel** and
restart. Each channel keeps separate saves, pending downloads, installed
updates, rollback history and automatic update preferences. Switching back
restores that channel's state. A new channel starts at the bundled game.
Publish an update for that starting game ID so new players can join it.

### Staged rollouts

Ship a desktop player with rollout support before scheduling an update.
Older players reject staged announcements, even after the final date.
Keep **Staged rollout** off for immediate delivery to both older and newer
players. Test your schedule on a preview channel first.

1. Open **Folders → Export → Desktop game update** with a signed feed
   configured. Enable **Staged rollout** and set **Initial players (%)**.
   The default starts at 10% and reaches everyone after one day. Enter 0%
   to hold downloads until a scheduled launch.
2. Set each stage's UTC date, time and **total** percentage. **Add stage**
   splits the final increase and moves full availability back by a day.
   Percentages increase in whole numbers. The last stage reaches 100%.
3. Check the summary, including how many players qualify now. Use
   **Export and publish…** to publish the whole schedule once. The signature
   fixes the dates and percentages. A retry reuses the same signed schedule.
   Keep this release's files alongside previous releases.

For example, this 3D CLI command starts with approximately 5% of players,
expands to 40% at noon UTC on January 2 and reaches everyone at noon UTC
on January 4. Replace the dates with your planned UTC times.

```sh
npm run package:game -- game.vde build-1.2 --preset copper.json --stream \
  --channel stable --update-from build-1.1/app/game.html \
  --sign-key /private/copper.cfkey \
  --rollout '5,40@2027-01-02T12:00Z,100@2027-01-04T12:00Z' --publish
```

The player checks on launch and when you choose **Game → Check for
updates…**. A local random value assigns this installation to a group for
each release and channel. No identifier goes to the server. Small groups
will vary from the requested share. Until eligible, players see the scheduled
time in local time and fetch only the announcement. The player uses its
system clock and rechecks eligibility before using a queued download.
Local installation from a file remains a separate, manual choice.

### Monitor and pause a rollout

Use this option when you operate an HTTPS feed and can run a Node 24 service
behind it. Ship a player that supports monitored announcements first.
Older players reject them. Ordinary staged releases still work on static hosting.

Under **Staged rollout**, enable **Monitor and pause automatically**. Choose
how many recent startup reports to count (2–10,000) and a failure percentage
(1–100). The default pauses delivery at two or more failures among the last
20 reports. Until there are 20 reports, the schedule continues. Choose a
sample and a first stage large enough to hear from players before expanding.

1. Export signed files for the new version. For the CLI example above, replace
   `--publish` with `--monitor 20,10`. Keep the preset, announcement and
   service database outside the public site. Only the public key is needed
   for registration. In the project checkout on your service host, run

   ```sh
   npm run game:monitor -- register build-1.2/3d-*.json --preset copper.json \
     --channel stable --db /private/rollouts.sqlite
   npm run game:monitor -- serve --db /private/rollouts.sqlite --port 8787
   ```

2. Forward GET and POST on the printed `url` to `127.0.0.1:8787`. Preserve
   the path and query, use HTTPS on the public side, disable caching and
   rate-limit anonymous requests at the proxy. Keep the SQLite file and
   its journal private. One service can handle multiple registered updates.
   Re-registering the same release preserves its state.
3. Use **Check rollout health…** in **Desktop game update** with the matching
   preset and channel. Select the signed JSON. Check the version, state and
   counters, then [publish the files](#publish-signed-updates). Repeat the
   check to refresh the snapshot. For a manual hold or to resume after
   investigation, run the local commands below with the full rollout ID.

   ```sh
   npm run game:monitor -- status --db /private/rollouts.sqlite
   npm run game:monitor -- pause --id "$ROLLOUT_ID" --db /private/rollouts.sqlite
   npm run game:monitor -- resume --id "$ROLLOUT_ID" --db /private/rollouts.sqlite
   ```

By default, only the operator can resume delivery. Each resume keeps lifetime
counts, starts a fresh sample and rejects late reports from the previous
window. **The original dates still apply.** If the final date has passed,
resuming opens the release to everyone. Check the signed schedule first.

Eligible players check [current status](../src/runtime/RolloutMonitor.ts)
before fetching a payload and again before switching. A pause, an unavailable
service or a stale response leaves the current build playable. Already running
installations and manual file installs are independent of the pause.

Players can opt in per channel under **Game → Share update startup results**.
Sharing starts off. A monitored startup that survives the 30-second trial
counts as healthy. A failed startup, crash or interrupted trial counts as a
failure. An early clean exit contributes no result. The player sends only
the outcome, the sample epoch and a random receipt for that attempt. It
[queues up to 32 reports](../src/player3d/StartupReports.ts) for up to
seven days, retries at launch and clears pending reports on opt-out.
The [service](../scripts/game-monitor.js) stores receipts for deduplication.
Your proxy may also log network addresses. Set appropriate retention and
access controls. Anonymous reports can be spoofed and participation varies.
Use the numbers as a warning signal and investigate before resuming.

### Resume a rollout automatically

For a temporary spike in failed startups, enable **Resume automatically**
under **Monitor and pause automatically**. Set **Quiet period (minutes)**
to 1–10,080 and **Maximum automatic resumes** to 1–10. For a single retry
after an hour, add `--auto-resume 60,1` alongside `--monitor 20,10` and
`--rollout` when signing the update. Use a current desktop player and
monitor service. Older players reject schedules with the new policy.

The quiet period starts at the automatic pause. Each new failure in that
window restarts the timer. Retrying the same receipt has no effect. The
service saves the deadline and advances the rollout on the first status
check or report at or after that deadline, including after a restart.
**Check rollout health…** shows the retry time and how many automatic
resumes have been used. A new pause after the last retry requires review.

Silence counts as a quiet period. A retry can expose a broken build to a
larger group if its scheduled share has increased. Use a manual `pause`
during investigation. It cancels any scheduled retry. Manual `resume`
keeps the remaining retry allowance unchanged. Neither command can undo
a signed withdrawal.

### Roll back a release across the fleet

Use this for a confirmed bad monitored update. A pause blocks new installs.
A fleet rollback also restores a previous build on installations that
already accepted that exact update. The order applies to one signed
announcement, including its channel, player mode and predecessor. Repeat
for any other affected announcements. **Withdrawal is permanent.**

Upgrade all monitor processes sharing the database first. Existing counts
and holds survive the upgrade. Re-register announcements created with the
older service once to attach the public verification key.

1. In **Desktop game update**, select the matching preset and use
   **Check rollout health…**. Confirm the version, channel and rollout ID.
   Choose **Sign fleet rollback…**, select the same signed announcement,
   confirm the scope and choose the private key. Save the order outside the
   public site. Signing alone leaves the rollout unchanged.
2. As an alternative to the editor, sign on the key holder's machine. The
   signing command works offline and needs no database.

   ```sh
   npm run game:monitor -- sign-rollback build-1.2/3d-*.json \
     --preset copper.json --channel stable --sign-key /private/copper.cfkey \
     --out /private/withdraw-1.2.json
   ```

3. Transfer only the order to the monitor operator. Use the complete ID
   from `status` for `ROLLOUT_ID`. On the service host, run

   ```sh
   npm run game:monitor -- rollback --id "$ROLLOUT_ID" \
     --authorization /private/withdraw-1.2.json --db /private/rollouts.sqlite
   npm run game:monitor -- status --db /private/rollouts.sqlite
   ```

4. Check for `rollback` in the CLI or **Withdrawn · fleet rollback** in the
   editor. Test a previously updated installation online. Verify the version
   and load its earlier save. Leave the monitor and the order available to
   installations that are still offline.

The monitor and the player independently verify the publisher's signature.
A player with automatic updates enabled checks at launch before displaying
the installed update. It uses its retained predecessor, falling back to
the bundled game if necessary. Both save slots are kept. Automatic delivery
pauses on that installation. A queued withdrawn update is discarded.
A running session stays open. **Game → Check for updates…** can offer a
rollback with confirmation, including when automatic checks are off.

An unreachable service or an invalid order cannot force a downgrade.
Players that previously received a valid withdrawal remember it locally.
Only updated desktop players that recorded the signed announcement at
installation can follow these orders. Bundled games, manually loaded files,
old installation slots without a receipt and unrelated channels are outside
this mechanism. Startup reporting remains optional.

### Publish signed updates

In **Desktop game update**, keep **Include incremental patch** enabled.
Leave the previous ID blank and select the previous HTML with its streams
or a `.cfupdate` when prompted. Under **After signing**, choose **Publish
over HTTPS** or **Publish to a site folder**. Click **Export and publish…**,
check the destination and confirm. **Export files only** is the default.

The CLI can build, check a save, sign and publish unattended. Use a new
output directory and a preset with the new version. For example, to release
a beta with the same streaming settings as the previous game, run

```sh
npm run package:game -- game.vde build-1.2 --preset copper.json --stream \
  --channel beta --update-from build-1.1/app/game.html --check-save player-save.json \
  --sign-key /private/copper.cfkey --publish
```

- **HTTPS** requires anonymous GET, HTTP 404 for missing files and conditional
  PUT with `If-None-Match: *`. Use direct URLs. If your host requires bearer
  credentials for writes, set `FOGWORKS_PUBLISH_TOKEN` in the job's secret
  environment and `FOGWORKS_PUBLISH_URL` to the exact final directory,
  e.g. `https://downloads.example.org/copper/beta/`. Only writes use the
  token. Avoid putting secrets in the preset or command line.
- **Site folder** uses `--publish-dir /srv/site/copper` in place of
  `--publish`. Pick an existing directory with hard-link support separate
  from the export, cache and private key. The publisher creates the channel
  subdirectory. For a staging folder, deploy its contents at the configured
  HTTPS address before checking the player.

The publisher verifies the full download and any smaller patch at the
destination before publishing the signed JSON. Identical files are reused.
Different bytes at an existing name stop publication. Keep a single successor
per predecessor and channel, then publish the next update from that successor.
An interrupted upload leaves the signed files in the local export. Retry
with the matching preset, channel and destination without access to the
private key. For a 3D HTTPS release with a single announcement, run

```sh
npm run game:publish -- build-1.2/3d-*.json --preset copper.json --channel beta
```

For a 2D export, supply its `2d-<previous-game-id>.json` instead. Include
`--publish-dir` on retries to a site folder. Keep the full file and any
patch beside the announcement. This workflow ships game content. Distribute
a new desktop build to upgrade the native player or change channel choices.

### Automatic rollback

New desktop players monitor an update during the first 30 seconds after
activation, including updates installed manually. The previous build stays
available until the new one draws its first frame. A renderer crash, a
reported player failure or an unanswered health check lasting 15 seconds
during startup triggers recovery. If the entire process stops before the
check finishes, recovery runs on the next launch. A normal quick quit
confirms the update.

The player restores the last working version or the bundled game and
pauses automatic updates in that channel. Check your progress before
turning updates back on. Saves from the failed version remain in their
own slots. If an issue appears later, use **Game → Roll back…**.

### Install or roll back

1. Save progress before switching versions. In **Game → Install update…** open
   the file and check the versions and migration notice. The player checks the
   title, mode, starting game ID, version and file contents. It starts the new
   game in a hidden window and switches after the first frame. Cancellation or
   a failed install leaves the current game open.
2. Load progress in the new game. Its own save takes priority. If that slot is
   absent, the player tries the immediate predecessor when permitted by a
   migration, then other allowed sources. Saving writes a separate slot.
3. **Game → Roll back…** returns to the previous working version, or the bundled
   game if no older update remains. **Restore bundled version** goes directly
   to the installed original. Saves from all versions remain on disk. Progress
   made in a later version is not copied backwards.

The player stores updates under `game-updates-v1` in its per-user profile.
Each original release and feed URL/key pair has a separate folder. Normal installs retain one
previous working version. If the active update is damaged at startup, the
player tries that fallback and then the bundled original, showing a warning.
A rollback discards the newer content as a fallback. Keep update files to
reinstall them later. Rolling back or recovering from a failed launch pauses
automatic updates. Players can turn them back on from **Game**.

## Game build cache

Desktop exports use `game-build-cache-v1` under the editor’s user data directory.
The command-line packager uses `Canvas-Fogworks/game-build-cache-v1` under the
per-user cache directory. Use `--cache-dir DIR` to put `game-build-cache-v1`
under a different, private directory outside the output. Use `--no-cache` or turn
off **Use game build cache** in the editor to bypass both reads and writes.

The cache stores 2D transition targets, 3D level analysis, model dependency lists,
cooked assets and package provenance. Keys include the exporter fingerprint, input
content and relevant options. Cooked products also depend on the target, optimization
switch, texture limit, compression format, triangle target and custom LOD settings.
Builds still read source files and sidecars, enforce path and size
limits and validate the final package. A sidecar edit changes the final package even
if the model’s dependency list is reusable.

The cache checks each record before reuse. Damaged records are rebuilt and unavailable
storage falls back to uncached work. Entries over 8 MiB are skipped. After publishing
a record, the exporter trims the cache to 512 records and 64 MiB. Delete the cache
folder between builds to reclaim space. Keep the cache private and out of distribution.

## Build a game installer

Choose **Build desktop installer** in the editor preset settings for a single
setup file. The CLI's `--installer` flag also keeps the unpacked build. It
implies `--desktop`. A preset with `"installer": true` does the same. Override
it with `--unpacked` for just the unpacked desktop build and regular CLI outputs.
Use the matching host platform, a unique title and a fresh version per release.

```sh
npm run package:game -- game.vde release-1 --preset Fogworks-Compact.json --installer
```

- On Windows, run the unsigned `.exe`. It installs under the current user's
  Local AppData Programs folder and adds a Start Menu shortcut. Remove it
  through Windows **Installed apps**. NSIS supports `/S` for silent installation.
- On Linux, run `bash copper-sky-3d-1.2.0-setup-linux-x64.run`. Use `--yes` to
  skip confirmation. The installer requires Bash, GNU core utilities, sed,
  grep, tar and gzip. It checks the payload digest, extracts into `XDG_DATA_HOME`
  (default `~/.local/share`) and creates an application menu entry. Run
  `uninstall.sh` in the printed game directory or run the installer again with
  `--uninstall` to remove it. The destination must allow execution.

Each version can coexist with earlier versions. Reinstalling the same version
requires removing it first. Uninstallation preserves player progress. Test
migrations before relying on saves from a previous release. These installers
are unsigned. The Linux payload checksum detects damage and provides no
publisher authentication.

## Build a standalone Windows or Linux player

Use `--desktop` on the system that will run the game. Linux builds require Linux
and Windows builds require Windows. Choose the matching cooking target or keep
original assets. The command rejects a Web or mismatched target before creating
the output directory. Each output directory must be new and its parent must exist.

On Linux, build a streamed game and test the packaged executable.

```sh
npm run package:game -- reference-projects/animated-3d.vde demo-linux --desktop --preset linux --stream
npm run smoke:player-startup -- demo-linux/desktop/linux-unpacked/canvas-fogworks-game
```

On Windows, build an inline game and test the packaged executable.

```powershell
npm run package:game -- "reference-projects/animated-3d.vde" "D:\game-builds\owned-demo" --desktop --preset windows
npm run smoke:player-startup -- "D:\game-builds\owned-demo\desktop\win-unpacked\Canvas Fogworks Game.exe"
```

`--stream` moves `buffer`, `image` and `hdr` payloads into `app/streams/<id>.bin`
and records their SHA-256 hashes in the manifest. glTF/GLB models, custom fonts,
embedded sound cues and screen-space text stay inline. The desktop host reads each
chunk on demand and checks its hash before handing it to the renderer. Use
`--inline` for HTML that opens directly in a browser. Both modes share the 32 MiB
payload budget.

`--world-partition cells.json` requires streaming. The declaration must name an
anchor and cells whose file IDs refer to streamed buffers, images or HDR payloads.
Omit the flag to build without a partition.

`--fonts DIR` reads `.ttf` and `.otf` files directly inside that directory. The
packager embeds only faces used by a level. Editor exports use registered fonts
from the current editor session.

The command always produces the game files and stages the desktop host. Adding
`--desktop` bundles the installed Electron runtime in the corresponding x64 output
directory below. Building a game leaves the editor installer unchanged.

| Path inside the new output directory | Purpose |
|---|---|
| `game.cfgame.json` | Validated package manifest |
| `game.provenance.json` | Unsigned hashes, packaged faces and profile warnings |
| `app/game.html` | Player and package, self-contained in inline mode |
| `app/main.cjs`, `app/progressPreload.js`, `app/package.json` | Dedicated Electron host and bounded progress bridge |
| `app/streams/<id>.bin` | Optional streamed buffer, image or HDR chunk |
| `desktop/win-unpacked/Canvas Fogworks Game.exe` | Windows x64 launcher |
| `desktop/linux-unpacked/canvas-fogworks-game` | Linux x64 launcher |

The launcher names above apply to unbranded presets. A custom title supplies
the Windows executable name and a lowercase Linux name. If the title contains
no ASCII letters or numbers, Linux uses `fogworks-game`.

For unpacked builds, distribute the **entire `win-unpacked` or `linux-unpacked` directory**, including
its libraries, resources and license notices. On Linux, preserve executable
permissions. Players can run the included executable without installing Node.
These are unsigned, unpacked apps. The command leaves distribution to you and
never publishes a release. A failed build can leave a partial output directory.
Retry with a new one.

`game.provenance.json` records `publisher`, `signature` and `certificate` as null.
Missing-author or default-icon warnings are expected. Windows reputation warnings
can still occur.

## Controls and lifecycle

Open **Controls** to change the [input settings](GAMEPLAY-FOUNDATIONS.md#named-input-actions).
The three input methods control the same player. Defaults are shown below.

| Action | Keyboard | Standard gamepad | Touch |
|---|---|---|---|
| Move on X/Z | WASD or arrows | Left stick or D-pad | Drag the stick |
| Move up / down | E / Q | Right / left bumper | Up / Down |
| Run (speed 7 instead of 4) | Shift | Right trigger | Run |
| Interact with the nearest eligible target | F | West (X) | Interact |

In **Gamepad**, press a button to check the live display and use the menus to remap buttons.
In **Touch**, choose **Always show** to try the overlay with a pointer on a desktop.
Preferences stay local to the browser storage available to the player.

- Restart reloads the entry. Stop releases the session/GPU resources; Start creates a fresh run.
- Set checkpoint and Respawn preserve runtime changes on the current level.
  Save progress and Load progress use a versioned, package-bound slot. Restore
  leaves the 3D player paused for Resume. A level with an [active ragdoll](3D-FOUNDATION.md#follow-animation-with-active-ragdolls)
  retains its simulation time along with the physical pose. See [save limits](GAMEPLAY-FOUNDATIONS.md).
- Blur or visibility loss clears held input and pauses. Choose **Resume**, release the
  buttons and center the stick before moving again. Hidden-page startup also begins paused.
- Typed level transitions load automatically. A load failure preserves the prior world and frame,
  pauses, and offers an explicit Retry level. It never retries on every animation frame.
- Rendering failure is visible and paused; Restart is the recovery action. Page exit removes
  listeners, cancels scheduling and releases the session and GPU resources.

The host reuses `PlayerSession3D`, shared loaders, the fixed-step solver and WebGL renderer.
It has no React/editor/Action dependency or editor preload. The desktop window enables sandboxing,
context isolation and web security, with Node integration disabled. It denies permissions,
downloads, new windows and navigation. Renderer requests are limited to the game HTML and embedded data/blob
resources. The HTML CSP also denies network connections. Only the native
host contacts the configured update directory. The host checks requests
and main-frame IPC against the exact URL it loads. The bundled game uses a
file URL. Updated content uses `fogworks-game://player/game.html` in an
isolated, in-memory session with the installed game's HTML template. The preload allows reads and writes to the game's
bounded save slot and reads of declared package streams by ID. The main process selects the paths.

SHA-256 verification checks the embedded package bytes before starting the player. The expected
digest is in the same HTML: it detects accidental damage, **not authenticity** against an attacker
who can replace both data and digest or replace the player program. The standalone JSON manifest
does not itself carry a digest. `game.provenance.json` repeats that manifest hash, per-file hashes,
the app version and an optional source revision. It is release provenance for inspection, not a
signature. The optional feed signature covers game content delivered through
that feed. The executable and installer remain unsigned.

## Verification and remaining gates

`npm run smoke:desktop` drives the installed editor bundles through the real
preload and native export handlers. It launches the two resulting games and
checks 2D progress restore and 3D presentation with streamed assets.
`smoke-desktop-update.js` serves the signed files in memory, checks patch
downloads and activation on a fresh launch, exercises manual install and
rollback and checks 2D save slots on both sides of a switch.

`npm run smoke:player-blockout` exports into a path containing `~`, as found in short Windows
profile names. The test opens the game, saves progress, reopens it and restores the saved position
to exercise both file loading and progress access under that path.

`npm run smoke:player` builds an owned two-level export, moves its source directory away, and
loads the actual standalone desktop window. It checks WebGL presentation, keyboard-driven level
transition, blur/pause, restart, Stop/Start, cleared input, absent Node/editor authority, denied
network/window/navigation actions and damaged-payload refusal. It also interacts, spawns, saves
through real IPC, closes/reopens the window, restores progress and refuses a corrupt save while
preserving the active level. It is included in `ci`.
Unit tests cover collection/path/size failures, graph identity and player event/error lifetime;
the browser dependency gate includes the actual standalone entry bundle.

The [native player commands](#build-a-standalone-windows-or-linux-player) launch
the executable in a hidden window with an isolated temporary profile. The smoke
checks that the player presents a WebGL frame, lacks editor and Node access and
responds to Stop. Disposable profiles may remain in the temporary directory.
On Linux x64, both the streamed Linux preset and an inline build with original
assets passed this check using `reference-projects/animated-3d.vde`. Clean-machine
certification remains separate.

Initial standalone verification on 2026-09-12: 2,260 Jest tests across 46 suites; 24 package/profile Node tests;
typecheck, module headers, build and Open–Edit–Save/level/authoring/standalone-player smokes passed.
The unsigned artifact at `release/player-verified-20260912/desktop/win-unpacked/` passed the
actual executable startup smoke. Its ASAR contains only `game.html`, `main.cjs` and `package.json`;
no editor, preload, reference folder or ignored asset pack is included in that earlier artifact. The earlier generated
`release/player-baseline-20260912/` build remains, as do existing editor installers.
The history-based documentation gate still flags uncommitted ENGINE-ROADMAP, GAME-PACKAGE,
PLAYER-RUNTIME and STANDALONE-PLAYER documents plus the pre-existing FEATURE-AUDIT/PLANNED-FIXES
source-history flags. Links, backlog JSON and whitespace checks pass. No commit or push was made.

Gameplay follow-up: 2,287 Jest tests across 48 suites, typecheck, headers, build and
file-workflow/level/authoring/player smokes pass. The new unsigned example at
`release/gameplay-foundation-20260912/desktop/win-unpacked/` passes actual executable startup.
This build adds only `progressPreload.js` to the earlier three-file ASAR allowlist. Existing
artifacts were retained; full process-crash/relaunch save acceptance is not claimed.

Screen-space `core.text` is drawn on a transparent canvas over the WebGL view, using the same
typesetter as the 2D player and any packaged font faces. Text that also has a 3D transform is not
projected as glyphs. Embedded sound rules use the shared Web Audio player. A cue that fires before
the context is running is held until the next click or key. Stop and Restart discard the
remaining cues in a batch even when a previous cue is still decoding. See the
[shared playback limits](PLAYER-RUNTIME.md#shared-audio). Closing Controls cancels a
pending key assignment.

`npm run smoke:player-acceptance` packages an owned scene that uses a custom face and an embedded
sound cue, deletes the source project and font directory, and launches the HTML under an isolated
profile. It checks WebGL presentation, registration of the packaged face, overlay text drawn with
that face, playback of the embedded cue, absent Node/editor authority, and a provenance record that
matches the HTML and contains no host path. The test uses the pause control to unlock audio and
lets the first simulation step deliver the start cue. On Linux it shows the player without taking
focus so the compositor continues sending frames. It is included in `ci`. The harness asks Electron for SwiftShader so a blocklisted host GPU
still has a context; that is clean-profile acceptance of the unpacked player, not hardware-GPU
certification or a signed Windows image on a separate computer.

A packaged game may declare `saveMigrations`. The desktop progress bridge reads a missing current
slot from those previous hashes only; the renderer still cannot choose a game id or path. Loading
that older slot does not write the new one. `npm run test:progress-crash` is the writer-kill check.

`npm run check:player-exe-evidence` scores a recorded `result.json` from a clean Windows machine.
The record must list WebGL, Stop, the packaged font, overlay text, the embedded cue, path-free
provenance, a level transition and a streamed payload, and it must keep `signing` and
`publisherMetadata` false. `--plan-out` writes `OPERATOR.txt`. With no result file the command
exits 2. That exit is the open manual gate, not a pass. This repository does not contain such a
result, and the checker does not launch the EXE or apply a certificate.

`npm run check:package-signature` verifies a detached statement when a certificate, a publisher
string, a signature and a byte-identical trust-anchor certificate are all supplied. With any of
those missing it exits 2. That exit is not a pass. The certificate subject is not used as a
publisher. `npm run check:world-partition` exits 2 when no cell table is supplied, and that exit
is not a pass. A declared table can be streamed by `createWorldPartitionSession` around a caller
focus: in-range cells load, a cancelled read is dropped, the anchor stays when a neighbor fails,
and residency cannot exceed 32 MiB. The packaged player does not pass the camera into that session.

Still open: a recorded clean Windows-machine pass of the unpacked EXE,
portable save files and multiple slots; long-session/GPU/device-loss evidence;
a real release certificate and publisher, camera-driven world-partition paging, executable updates and broader platform support. F1 remains partial.
Asset redistribution and attribution remain the game author's responsibility: an ignored pack
does not become redistributable just because a project references it.

[Editor release signing](RELEASING.md#configure-editor-signing) is separate from
game exports. The installed editor generates a new unsigned game launcher.
It leaves the signed editor file intact and excludes the editor's certificate
and archive digest from the game. The [installer lifecycle tests](INSTALLER-TESTING.md) use unsigned local builds.

Implementation was checked against [Electron security](https://www.electronjs.org/docs/latest/tutorial/security),
[request interception](https://www.electronjs.org/docs/latest/api/web-request),
[Node bounded file reads](https://nodejs.org/api/fs.html#filehandlereadbuffer-offset-length-position),
[browser SHA-256](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest) and the installed
electron-builder 26.15.3 API/types at the time. The current build uses Electron 43.10.1 and electron-builder 26.18.1. The clean Windows player test still requires a separate run.
