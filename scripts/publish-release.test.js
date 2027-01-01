/**
 * @module publish-release.test
 * @description Simulate GitHub writes failing before and after the server commits them.
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { filenames, checksums, readManifest } = require("./release");
const { publishRelease } = require("./publish-release");

const bot = { login: "github-actions[bot]" };
const commit = "a".repeat(40);
const reply = (value, status = 200, headers) => Response.json(value, { status, headers });

async function fixture(t, tag = "v0.0.21") {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "release-retry-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const version = tag.replace(/^v/, "");
    const downloads = path.join(directory, "downloads"), manifest = path.join(directory, "manifest");
    fs.mkdirSync(downloads);
    fs.mkdirSync(manifest);
    const files = filenames(version);
    for (const name of files) fs.writeFileSync(path.join(downloads, name), name);
    fs.writeFileSync(path.join(manifest, "SHA256SUMS"), await checksums(downloads, version));
    fs.writeFileSync(path.join(manifest, "NOTES.md"), "Notes for " + version + "\n");
    const calls = [], delays = [], logs = [];
    const state = { releases: [], calls, logs, delays, downloads, sha: commit, files, manifest };
    state.manifestDigest = readManifest(manifest,version,false).digest;
    const request = async (url, { method, headers, body, redirect }) => {
        const u = new URL(url);
        assert.equal(redirect, "error");
        assert.equal(headers.Authorization, "Bearer token");
        assert.equal(u.protocol, "https:");
        assert.equal(u.host, body instanceof Blob ? "uploads.github.com" : "api.github.com");
        assert.match(u.pathname, /^\/repos\/owner\/app\//);
        const route = method + " " + u.pathname.slice("/repos/owner/app/".length);
        calls.push(route);
        const before = await state.before?.(route);
        if (before) return before;
        const current = state.releases[0];
        let result;
        if (route === "GET commits/refs/tags/" + tag) result = reply({ sha: state.sha });
        else if (route === "GET releases") {
            const start = (Number(u.searchParams.get("page")) - 1) * 100;
            result = reply(state.releases.slice(start, start + 100));
        } else if (route === "POST releases") {
            const release = { id: 42, author: bot, assets: [], ...JSON.parse(body) };
            assert.equal(release.draft, true);
            assert.equal(release.target_commitish, commit);
            state.releases.push(release);
            result = reply(release, 201);
        } else if (route === "GET releases/42") result = reply(current);
        else if (route === "POST releases/42/assets") {
            assert.ok(current.draft);
            const name = u.searchParams.get("name");
            assert.ok(!current.assets.some(a => a.name === name), "Duplicate upload " + name);
            const bytes = await body.arrayBuffer();
            const asset = { id: current.assets.length + 1, name, size: bytes.byteLength, state: "uploaded",
                uploader: bot, digest: "sha256:" + createHash("sha256").update(Buffer.from(bytes)).digest("hex") };
            current.assets.push(asset);
            result = reply(asset, 201);
        } else if (route === "DELETE releases/assets/123") {
            assert.ok(current.draft);
            current.assets = current.assets.filter(a => a.id !== 123);
            result = new Response(null, { status: 204 });
        } else if (route === "PATCH releases/42") {
            assert.ok(current.draft);
            assert.equal(current.assets.length, state.signed ? 11 : 6);
            assert.deepEqual(JSON.parse(body), { draft: false });
            current.draft = false;
            result = reply(current);
        } else assert.fail(route);
        return await state.after?.(route) ?? result;
    };
    state.run = () => publishRelease({ token: "token", repo: "owner/app", version, tag, commit, directory, request, manifestDigest:state.manifestDigest,
        delay: async ms => delays.push(ms), log: message => logs.push(message) });
    state.count = route => calls.filter(s => s === route).length;
    return state;
}

test("a 500 publishing v0.0.21 retries just the final write, then a rerun is read-only", async t => {
    const s = await fixture(t);
    s.before = route => route === "PATCH releases/42" && s.count(route) === 1 && reply({}, 500) || undefined;
    assert.equal(await s.run(), 42);
    assert.equal(s.releases[0].draft, false);
    assert.deepEqual(s.delays, [2000]);
    assert.equal(s.count("POST releases"), 1);
    assert.equal(s.count("POST releases/42/assets"), 6);
    assert.equal(s.count("PATCH releases/42"), 2);
    s.calls.length = 0;
    assert.equal(await s.run(), 42);
    assert.ok(s.calls.every(route => route.startsWith("GET ")));
});

test("lost create, upload and publish responses reconcile against the same prerelease", async t => {
    const s = await fixture(t, "1.0.0-rc.3");
    s.after = route => {
        if (route === "POST releases") return reply({}, 503);
        if (route === "POST releases/42/assets" && s.count(route) === 3) throw new TypeError("connection reset");
        if (route === "PATCH releases/42") return reply({}, 500);
    };
    await s.run();
    assert.deepEqual(s.delays, [2000, 4000, 8000]);
    assert.equal(s.releases.length, 1);
    assert.equal(s.releases[0].prerelease, true);
    assert.equal(s.releases[0].draft, false);
    assert.equal(s.count("POST releases/42/assets"), 6);
    assert.equal(s.count("PATCH releases/42"), 1);
});

test("resume a partial draft on a new attempt and clean only the bot's empty starter", async t => {
    const s = await fixture(t);
    s.before = route => {
        if (route === "POST releases/42/assets" && s.count(route) === 3) {
            s.releases[0].assets.push({ id: 123, name: s.files[2], size: 0, uploader: bot, state: "starter" });
            throw new Error("job interrupted");
        }
    };
    await assert.rejects(s.run(), /interrupted/);
    s.before = undefined;
    s.calls.length = 0;
    await s.run();
    assert.equal(s.count("DELETE releases/assets/123"), 1);
    assert.equal(s.count("POST releases/42/assets"), 4);
    assert.equal(s.count("POST releases"), 0);
    assert.equal(s.releases[0].draft, false);
});

test("a changed tag or damaged local build blocks release creation and rechecks before publish", async t => {
    const s = await fixture(t);
    s.sha = "b".repeat(40);
    await assert.rejects(s.run(), /tested commit/);
    assert.equal(s.count("POST releases"), 0);
    s.sha = commit;
    s.after = route => { if (route === "POST releases/42/assets") s.sha = "c".repeat(40); };
    await assert.rejects(s.run(), /tested commit/);
    assert.equal(s.count("PATCH releases/42"), 0);
    assert.equal(s.releases[0].draft, true);
    fs.appendFileSync(path.join(s.downloads, s.files[0]), "damage");
    s.calls.length = 0;
    await assert.rejects(s.run(), /manifest/);
    assert.deepEqual(s.calls, []);
});

test("foreign drafts, conflicting metadata or bytes, extra files and incomplete public releases are never changed", async t => {
    const s = await fixture(t);
    await s.run();
    const original = structuredClone(s.releases[0]);
    for (const edit of [
        r => { r.author = { login: "someone" }; },
        r => { r.body += "edited"; },
        r => { r.prerelease = true; },
        r => { r.assets[1].digest = "sha256:" + commit; },
        r => { r.assets.push({ name: "extra" }); },
        r => { r.assets.push(r.assets[0]); },
        r => { r.assets[0].state = "starter"; },
        r => { r.assets[0] = { id: 123, state: "starter", size: 0, name: s.files[0] }; },
        r => { r.draft = false; r.assets.pop(); },
        r => { s.releases.push({ ...r, id: 43 }); }
    ]) {
        const copy = structuredClone(original);
        copy.draft = true;
        s.releases = [copy];
        edit(copy);
        s.calls.length = 0;
        await assert.rejects(s.run(), /conflict|duplicate|incomplete|Multiple/);
        assert.ok(s.calls.every(route => route.startsWith("GET ")));
    }
    assert.deepEqual(s.delays, []);
});

test("searches past the first page and respects rate limits, permissions and bounded retries", async t => {
    const s = await fixture(t);
    await s.run();
    s.releases.unshift(...Array.from({ length: 100 }, () => ({ tag_name: "unrelated" })));
    s.before = route => {
        if (route === "GET releases" && !s.delays.length) return reply({}, 429, { "retry-after": "7" });
    };
    assert.equal(await s.run(), 42);
    assert.deepEqual(s.delays, [7000]);
    s.before = () => reply({}, 403);
    await assert.rejects(s.run(), /403/);
    s.before = () => reply({}, 503, { "retry-after": "600" });
    await assert.rejects(s.run(), /Re-run/);
    assert.deepEqual(s.delays, [7000]);
    s.before = () => reply({}, 502);
    await assert.rejects(s.run(), /Re-run/);
    assert.deepEqual(s.delays, [7000, 2000, 4000, 8000, 16000]);
});

test("a lost response to the fifth publish can still be confirmed without another write", async t => {
    for (const committed of [true, false]) {
        const s = await fixture(t);
        const publish = "PATCH releases/42";
        s.before = route => {
            if (route === publish && (!committed || s.count(route) < 5)) return reply({}, 500);
        };
        s.after = route => { if (route === publish) throw new TypeError("disconnected"); };
        if (committed) assert.equal(await s.run(), 42);
        else await assert.rejects(s.run(), /Re-run failed jobs/);
        assert.equal(s.count(publish), 5);
        assert.equal(s.count("POST releases/42/assets"), 6);
        assert.equal(s.releases[0].draft, !committed);
        assert.deepEqual(s.calls.slice(-2), ["GET commits/refs/tags/v0.0.21", "GET releases/42"]);
    }
});

test("a conflicting upload detected during publication leaves the draft intact", async t => {
    const s = await fixture(t);
    s.after = route => {
        if (route === "POST releases/42/assets" && s.count(route) === 6) s.releases[0].assets[5].digest = null;
    };
    await assert.rejects(s.run(), /conflicts.*SHA256SUMS/);
    assert.equal(s.count("PATCH releases/42"), 0);
    assert.equal(s.releases[0].draft, true);
    assert.deepEqual(s.delays, []);
});

test("OpenPGP signatures survive a dropped upload response and a read-only rerun", async t => {
    const s = await fixture(t,"v1.2.3");
    s.signed = true;
    const names = [...s.files.slice(1),"SHA256SUMS"].map(name => name + ".asc");
    for (const name of names) fs.writeFileSync(path.join(s.manifest,name),"fixture signature " + name);
    s.manifestDigest = readManifest(s.manifest,"1.2.3",true).digest;
    s.after = route => {
        if (route === "POST releases/42/assets" && s.count(route) === 9) throw new TypeError("lost response");
    };
    await s.run();
    assert.deepEqual(s.delays,[2000]);
    assert.deepEqual(s.releases[0].assets.map(a => a.name),[...s.files,"SHA256SUMS",...names]);
    assert.equal(s.count("POST releases/42/assets"),11);
    s.calls.length = 0;
    await s.run();
    assert.ok(s.calls.every(route => route.startsWith("GET ")));
    s.calls.length = 0;
    fs.appendFileSync(path.join(s.manifest,names[0]),"changed");
    await assert.rejects(s.run(),/manifest changed/);
    fs.unlinkSync(path.join(s.manifest,names[0]));
    await assert.rejects(s.run(),/incomplete release manifest/);
    for (const name of names.slice(1)) fs.unlinkSync(path.join(s.manifest,name));
    await assert.rejects(s.run(),/manifest changed/);
    assert.deepEqual(s.calls,[]);
});
