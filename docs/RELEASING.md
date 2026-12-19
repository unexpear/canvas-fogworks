# Publishing Canvas Fogworks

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

For a transient build failure, rerun the failed jobs in Actions. If an upload was interrupted, check GitHub Releases for a partial draft before retrying. The workflow does not overwrite published releases. If source changes are needed, commit the fix and push a fresh version tag.
