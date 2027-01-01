# Publishing Canvas Fogworks

<!-- describes: scripts/release.js, scripts/publish-release.js, scripts/sign-windows.js, scripts/sign-windows.ps1, scripts/sign-linux.js, build/release-notes.md, .github/workflows/ci.yml, .github/workflows/release.yml -->

Push a new version tag on a commit that includes [the release workflow](../.github/workflows/release.yml). For example, to publish 0.0.6 from the current commit, run

```sh
git tag -a v0.0.6 -m "Canvas Fogworks 0.0.6"
git push origin v0.0.6
```

Use a different version for each release. Push one tag at a time using your own Git credentials. A tag created by a workflow with its default `GITHUB_TOKEN` will not start a second workflow.

The tag supplies the version. Each build updates the runner’s copies of `package.json` and `package-lock.json` before installing dependencies. The repository files stay unchanged. Both `v1.2.3` and `1.2.3` work. Use `v1.2.3-alpha.1`, `v1.2.3-beta.1` or `v1.2.3-rc.1` for a GitHub prerelease. The three numeric version components must each fit in 16 bits for Windows.

## Test before publishing

In **Actions → Release → Run workflow**, choose the branch and enter the tag you want to simulate. This runs the build and verification jobs without creating a tag or a release. Download the **packages-windows**, **packages-linux** and **manifest** artifacts from the run summary within seven days.

On Windows, run `npm run smoke:package` to build the unsigned installer
and test the unpacked app. When invoking Electron Builder directly from PowerShell,
quote `"-c.directories.output=release"` so the output setting reaches the
builder as one argument.

## What ships

The Windows job runs full CI, builds the x64 NSIS installer and tests
the unpacked app. The Linux job packages the x86-64 editor for Ubuntu,
Arch Linux, Bazzite and other Linux desktops. It tests startup and
open–edit–save from each package on Ubuntu. Arch packaging uses the
pinned container in [arch.sh](../build/linux/arch.sh). The portable
archive needs no installation or FUSE.

The verification job requires exactly five packages for the tag. On a
tag push, [GitHub signs build provenance](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
for every package and `SHA256SUMS` using the workflow identity. The job
requires permission to write attestations and request an identity token.
No publisher certificate or long-lived private key is needed for this
step. This public repository can use the feature on GitHub Free.
A private fork needs an eligible plan.

## Configure editor signing

Publisher signatures are optional and independent for Windows and Linux.
Configure them under **Settings → Secrets and variables → Actions**.
Store credentials as **Secrets** and switches and public fingerprints as
**Variables**. Protect release tags and restrict who can push trusted
workflow code before enabling these credentials. Keep private keys outside
the checkout. Certificate details or public keys may identify the publisher.

| Type | Name | Value |
| --- | --- | --- |
| Secret | `WINDOWS_CERTIFICATE` | Base64 of a password-protected PFX containing the code-signing certificate and private key |
| Secret | `WINDOWS_CERTIFICATE_PASSWORD` | PFX password |
| Variable | `WINDOWS_CERTIFICATE_SHA256` | 64 hex digits of SHA-256 over the DER leaf certificate, without separators |
| Variable | `WINDOWS_SIGNING_ENABLED` | `true` after installing the Windows credentials |
| Secret | `LINUX_SIGNING_KEY` | ASCII-armored, passphrase-protected OpenPGP private signing key. Prefer a dedicated signing subkey. |
| Secret | `LINUX_SIGNING_PASSPHRASE` | Nonempty single-line passphrase |
| Variable | `LINUX_SIGNING_FINGERPRINT` | Exact 40-hex-digit fingerprint of the signing key or subkey, without spaces |
| Variable | `LINUX_SIGNING_ENABLED` | `true` after installing the Linux credentials |

Leave either switch unset or set it to `false` for a build without that
publisher signature. A missing key, mismatched fingerprint or verification
failure stops publication when the switch is on. Release notes state the
result for each platform. Manual dispatch, branch and pull request checks
use the unsigned packaging path. Standalone game exports and update keys
are separate from these editor credentials.

- On a release tag, the [Windows signing step](../scripts/sign-windows.ps1)
  opens the PFX in a temporary user store entry and removes it after
  packaging. It selects that certificate for SHA-256 Authenticode signing
  with an [RFC 3161 timestamp](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool).
  Both the app and installer must pass Windows trust, timestamp and
  certificate checks. Use a certificate trusted on the Windows runner.
  This integration requires an exportable PFX. Hardware-backed and cloud
  signing services need a separate integration.
- The [Linux signer](../scripts/sign-linux.js) uses GnuPG with a temporary
  keyring. It signs each of the four Linux packages and `SHA256SUMS`
  after testing. It verifies all five signatures before the workflow
  stages the armored `.asc` files. Distribute the corresponding public key
  and fingerprint through a trusted channel. These are
  [detached signatures](https://www.gnupg.org/documentation/manuals/gnupg/Operational-GPG-Commands.html)
  for downloaded files. Linux package managers will not automatically
  verify them on local installation.

The verification job passes a digest covering the checksums, exact release
notes and expected signature files to the publisher. Only the publish job
has permission to write repository contents. It checks that digest, the
five packages and the tag before publishing six files, or eleven when
Linux signing is enabled.

### Check a download

Use the actual path and tag in the following commands. The GitHub CLI
checks the [attestation](https://cli.github.com/manual/gh_attestation_verify)
against the repository, release workflow and source tag.

```sh
gh attestation verify FILE --repo unexpear/canvas-fogworks \
  --signer-workflow unexpear/canvas-fogworks/.github/workflows/release.yml \
  --source-ref refs/tags/TAG
```

For an OpenPGP-signed download, obtain the public key independently and
confirm its signing fingerprint. With that key in your keyring, run
`gpg --verify FILE.asc FILE` and check the reported signer. For Windows,
inspect **Properties → Digital Signatures** or run
`Get-AuthenticodeSignature -LiteralPath .\FILE.exe` in PowerShell and
check the publisher and status. Older tags use the workflow stored at
their commit.

## Recover a failed release

Open the original **Actions → Release** run for the tag. If **Publish or
resume the verified release** fails, check its last message before
retrying. Keep the tag and draft in place.

- The [publisher](../scripts/publish-release.js) gets five attempts for
  transient API failures. It waits 2, 4, 8 and 16 seconds between attempts,
  respecting longer server delays. A delay over two minutes ends the job.
  It checks GitHub again after a lost response, including an HTTP 500
  while publishing.
- After a longer outage, use **Re-run failed jobs** on that same tag run
  while its artifacts are available. This reuses the successful jobs'
  tested downloads. A manual **Run workflow** is a test build only.
- The publisher checks the original commit, release author, title, notes
  and prerelease flag. It reuses matching files, uploads missing ones and
  can clear a [zero-byte starter](https://docs.github.com/en/rest/releases/assets#upload-a-release-asset)
  left by the bot in a draft. It compares the size and SHA-256 digest
  of all five packages, checksums and any signatures, then checks the tag again.
  If GitHub already published the matching release, verification succeeds
  without writing anything.
- A moved tag, extra file, differing digest or conflicting draft stops the
  job. Inspect the conflict before taking further action. The publisher
  leaves completed uploads and public releases intact. For a source fix or
  expired build artifacts, create a fresh version tag on the intended commit.

**Re-run failed jobs** also works for failed build or test steps. Those
steps report their own errors and do not enter the publishing retry loop.
The recovery logic applies to tags that include this workflow. Earlier
runs retain the workflow from their original commit.
