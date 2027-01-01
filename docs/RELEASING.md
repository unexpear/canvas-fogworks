# Publishing Canvas Fogworks

<!-- describes: scripts/release.js, scripts/publish-release.js, build/release-notes.md -->

Push a new version tag on a commit that includes [the release workflow](../.github/workflows/release.yml). For example, to publish 0.0.6 from the current commit, run

```sh
git tag -a v0.0.6 -m "Canvas Fogworks 0.0.6"
git push origin v0.0.6
```

Use a different version for each release. Push one tag at a time using your own Git credentials. A tag created by a workflow with its default `GITHUB_TOKEN` will not start a second workflow.

The tag supplies the version. Each build updates the runner’s copies of `package.json` and `package-lock.json` before installing dependencies. The repository files stay unchanged. Both `v1.2.3` and `1.2.3` work. Use `v1.2.3-alpha.1`, `v1.2.3-beta.1` or `v1.2.3-rc.1` for a GitHub prerelease. The three numeric version components must each fit in 16 bits for Windows.

## Test before publishing

In **Actions → Release → Run workflow**, choose the branch and enter the tag you want to simulate. This runs the build and verification jobs without creating a tag or a release. Download the **packages-windows**, **packages-linux** and **manifest** artifacts from the run summary within seven days.

## What ships

The Windows job runs the full CI suite, builds the unsigned x64 NSIS installer and tests the unpacked app. The Linux job builds a shared x86-64 editor and packages it for Ubuntu, Arch Linux, Bazzite and other Linux desktops. It tests startup and open–edit–save from each package on the Ubuntu runner. Arch packaging uses the pinned Arch container in [arch.sh](../build/linux/arch.sh). The portable archive needs no system installation or FUSE.

The verification job requires all five downloads with the requested version and creates `SHA256SUMS` and the release notes. Only a newly pushed tag can start the job with write access. The job checks that the tag still points at the tested commit and that all hashes match, then publishes the downloads and `SHA256SUMS` to [GitHub Releases](https://github.com/unexpear/canvas-fogworks/releases).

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
  of all five packages and the manifest, then checks the tag again.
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
