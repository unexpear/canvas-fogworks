/** @module game-monitor.test @description Exercise real local HTTP requests, SQLite persistence and operator changes. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { generateKeyPairSync, randomBytes, sign } = require("node:crypto");
const { mkdtempSync, rmSync, readFileSync, writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { monitorDatabase, monitorServer } = require("./game-monitor");
const { signRollback, verifyRollback } = require("../src/runtime/rollbackOrder");
const { verificationKey } = require("../src/electron/updateKeys");

const id = "a".repeat(64), other = "b".repeat(64);
const config = { id, url: "https://example.org/game/beta/rollouts/" + id,
    rollout: { monitor: { sampleSize: 4, failurePercent: 50 } } };
const scheduled = { ...config, rollout: { monitor: { ...config.rollout.monitor, resume: { minutes: 1, maxAttempts: 2 } } } };
function start(t, release = config, clock) {
    const dir = mkdtempSync(join(tmpdir(), "monitor-"));
    const file = join(dir, "health.sqlite");
    const store = release && monitorDatabase(file, true, clock);
    t.after(() => {
        store?.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
    });
    store?.register(release);
    return { store, dir, file };
}
const event = (failed, epoch = 1) => ({ epoch, receipt: randomBytes(32).toString("hex"), outcome: failed ? "failed" : "healthy" });

function trigger(store, epoch) {
    for (const failed of [false, true, false, true]) assert.ok(store.report(id, event(failed, epoch)));
    assert.equal(store.status(id).state, "automatic");
}

test("monitor uses the last complete window, latches pauses and preserves independent channels after restart", t => {
    const { store, file } = start(t);
    store.register({ ...config, id: other, url: "https://example.org/game/stable/rollouts/" + other });
    const first = event(true);
    store.report(id, first);
    store.report(id, first);
    store.report(id, { ...first, outcome: "healthy" });
    assert.equal(store.status(id).recent, 1);
    assert.equal(store.status(id).state, "active");
    for (let i = 0; i < 4; ++i) store.report(id, event(false));
    store.report(id, event(true));
    assert.equal(store.status(id).state, "active");
    assert.equal(store.status(id).recentFailed, 1);
    store.report(id, event(true));
    assert.equal(store.status(id).state, "automatic");
    for (let i = 0; i < 4; ++i) store.report(id, event(false));
    store.register(config);
    assert.equal(store.status(id).state, "automatic");
    assert.equal(store.status(id).triggerFailures, 2);
    assert.equal(store.status(other).recent, 0);
    const operator = monitorDatabase(file);
    try {
        assert.equal(operator.status(id).state, "automatic");
        assert.equal(operator.command(id, "resume").recent, 0);
        assert.equal(store.report(id, event(true)), false);
        assert.equal(store.status(id).failed, 3);
        assert.equal(store.report(id, event(false, 2)), true);
        assert.equal(store.status(id).recent, 1);
        assert.equal(operator.command(id, "pause").state, "manual");
        assert.throws(() => operator.command(id, "pause"));
        assert.equal(store.status(id).state, "manual");
    } finally { operator.close(); }
});

test("only fresh failures extend the quiet period, and automatic resumes stop at the signed cap", t => {
    let now = 1000000;
    const { store, file } = start(t, scheduled, () => now);
    trigger(store, 1);
    assert.equal(store.status(id).resumeAt, now + 60000);
    now += 20000;
    const late = event(true);
    store.report(id, late);
    const deadline = now + 60000;
    now = deadline - 1;
    store.report(id, event(false));
    store.report(id, late);
    assert.equal(store.status(id).resumeAt, deadline);
    assert.equal(store.status(id).state, "automatic");
    now++;
    const second = monitorDatabase(file, false, () => now);
    try {
        assert.deepEqual(second.list()[0], {
            ...scheduled, epoch: 2, state: "active", resumes: 1, healthy: 3, failed: 3,
            recent: 0, recentFailed: 0, triggerFailures: 0
        });
    } finally { second.close(); }
    assert.equal(store.status(id).epoch, 2);
    assert.equal(store.report(id, event(true, 1)), false);
    trigger(store, 2);
    now += 60000;
    assert.equal(store.report(id, event(true, 2)), false);
    assert.equal(store.status(id).resumes, 2);
    trigger(store, 3);
    now += 1000000;
    assert.equal(store.status(id).state, "automatic");
    assert.ok(!("resumeAt" in store.status(id)));
    assert.equal(store.command(id, "resume").resumes, 2);
    trigger(store, 4);
    assert.ok(!("resumeAt" in store.status(id)));
});

test("operator hold cancels a pending resume across restarts, preserving the retry allowance", t => {
    let now = 100000;
    const { store, file } = start(t, scheduled, () => now);
    trigger(store, 1);
    const operator = monitorDatabase(file, false, () => now);
    try {
        assert.equal(operator.command(id, "pause").state, "manual");
        now += 100000;
        store.report(id, event(true));
        assert.equal(store.status(id).state, "manual");
        assert.ok(!("resumeAt" in store.status(id)));
        assert.equal(operator.command(id, "resume").resumes, 0);
        trigger(store, 2);
        assert.equal(store.status(id).resumeAt, now + 60000);
    } finally { operator.close(); }
});

test("migration preserves existing paused records and receipts and pins the missing release key once", t => {
    const { file } = start(t, null);
    const old = new DatabaseSync(file);
    const receipt = event(true);
    try {
        old.exec(`CREATE TABLE releases (id TEXT PRIMARY KEY, config TEXT NOT NULL, epoch INTEGER,
            state TEXT, healthy INTEGER, failed INTEGER, triggerFailures INTEGER) STRICT;
            CREATE TABLE outcomes (seq INTEGER PRIMARY KEY, id TEXT, receipt TEXT, epoch INTEGER, failed INTEGER,
            UNIQUE(id,receipt)) STRICT;`);
        old.prepare("INSERT INTO releases VALUES(?,?,1,'manual',0,1,0)").run(id, JSON.stringify(config));
        old.prepare("INSERT INTO outcomes VALUES(1,?,?,1,1)").run(id, receipt.receipt);
    } finally { old.close(); }
    const { privateKey } = generateKeyPairSync("ed25519");
    const registered = { ...config, publicKey: verificationKey(privateKey) };
    const signature = signRollback(privateKey, id);
    const store = monitorDatabase(file);
    try {
        assert.throws(() => store.command(id, "rollback", signature), /Register/);
        assert.throws(() => store.register({ ...registered, url: "https://example.org/other/" }), /mismatch/);
        store.register(registered);
        store.register(registered);
        assert.throws(() => store.register({ ...registered, publicKey: "another key" }), /mismatch/);
        store.report(id, receipt);
        assert.deepEqual(store.status(id), { id, state: "manual", epoch: 1, failed: 1, healthy: 0, resumes: 0,
            recent: 1, recentFailed: 1, triggerFailures: 0 });
        assert.equal(store.command(id, "rollback", signature).state, "rollback");
    } finally { store.close(); }
    const reopened = monitorDatabase(file);
    try {
        reopened.register(registered);
        assert.equal(reopened.status(id).rollbackSignature, signature);
        assert.throws(() => reopened.command(id, "resume"), /rolled back/);
    } finally { reopened.close(); }
});

async function serve(t, store) {
    const server = monitorServer(store);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(done => server.close(done)));
    const base = "http://127.0.0.1:" + server.address().port;
    const url = base + new URL(config.url).pathname;
    const send = (data, path = url) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data) }).then(r => r.status);
    return { url, send };
}

test("only the registered channel accepts bounded anonymous outcomes, never operator commands", async t => {
    const { store } = start(t);
    const { url, send } = await serve(t, store);
    const check = "d".repeat(32);
    const response = await fetch(url + "?check=" + check);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const state = await response.json();
    assert.equal(state.check, check);
    assert.equal(state.id, id);
    assert.equal(state.state, "active");
    assert.equal(await send(event(true), url.replace("/beta/", "/stable/")), 404);
    assert.equal(await send(event(true), url + "/pause"), 404);
    assert.equal((await fetch(url, { method: "DELETE" })).status, 405);
    assert.equal(await send("x".repeat(300)), 413);
    assert.equal(await send({ ...event(true), secret: "invalid" }), 400);
    assert.equal(await send({ ...event(true), outcome: "pause" }), 400);
    assert.equal(await send(event(true, 2)), 409);
    assert.equal(store.status(id).recent, 0);
    const duplicate = event(true);
    const statuses = await Promise.all([duplicate, duplicate, event(false), event(true), event(false)].map(item => send(item)));
    assert.deepEqual(statuses, Array(5).fill(204));
    const paused = await (await fetch(url)).json();
    assert.equal(paused.state, "automatic");
    assert.equal(paused.recentFailed, 2);
    assert.ok(!JSON.stringify(paused).includes(duplicate.receipt));
});

test("HTTP checks resume exactly once and expose only a verified, terminal rollback for the selected release", async t => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const publicKey = verificationKey(privateKey);
    let now = 100000;
    const { store } = start(t, { ...scheduled, publicKey }, () => now);
    store.register({ ...config, id: other, url: "https://example.org/game/stable/rollouts/" + other, publicKey });
    const { url, send } = await serve(t, store);
    const get = () => fetch(url).then(response => response.json());
    trigger(store, 1);
    assert.equal((await get()).resumeAt, now + 60000);
    now += 60000;
    const reads = await Promise.all([get(), get()]);
    assert.deepEqual(reads.map(row => [row.resumes, row.epoch, row.state]), [[1, 2, "active"], [1, 2, "active"]]);
    trigger(store, 2);
    const signature = signRollback(privateKey, id);
    assert.equal(await send({ id, signature }), 400);
    assert.equal(await send({ id, signature }, url + "/rollback"), 404);
    assert.throws(() => store.command(id, "rollback"), /authorization/);
    assert.throws(() => store.command(other, "rollback", signature), /authorization/);
    const foreign = signRollback(generateKeyPairSync("ed25519").privateKey, id);
    assert.throws(() => store.command(id, "rollback", foreign), /authorization/);
    assert.equal((await get()).state, "automatic");
    const result = store.command(id, "rollback", signature);
    assert.deepEqual(store.command(id, "rollback", signature), result);
    assert.throws(() => store.command(id, "resume"), /rolled back/);
    assert.throws(() => store.command(id, "pause"), /rolled back/);
    now += 600000;
    assert.equal(await send(event(true, 2)), 409);
    const response = await get();
    assert.deepEqual(response, result);
    assert.equal(response.state, "rollback");
    assert.equal(response.rollbackSignature, signature);
    assert.ok(!("resumeAt" in response) && !("publicKey" in response));
    assert.equal(store.status(other).state, "active");
});

test("operator can sign offline and authorize rollback without transferring the private key to the monitor", t => {
    const { dir, file } = start(t, null);
    const write = (name, data) => {
        const path = join(dir, name);
        writeFileSync(path, data);
        return path;
    };
    const keyFile = name => {
        const { privateKey } = generateKeyPairSync("ed25519");
        const path = write(name, privateKey.export({ format: "pem", type: "pkcs8" }));
        return { key: privateKey, path };
    };
    const { key, path } = keyFile("signing.cfkey");
    const publicKey = verificationKey(key);
    const title = "Copper", version = "1.1.0", url = "https://example.org/game/";
    const preset = write("preset.json", JSON.stringify({
        format: "canvas-fogworks-export-preset", version: 1, name: title, stream: false, cache: true,
        branding: { title, version, updates: { url, publicKey, channel: "stable", channels: ["stable", "beta"] } }
    }));
    const release = {
        format: "canvas-fogworks-game-feed-v3", title, version, url, channel: "beta", mode: "3d",
        fromGameId: id, gameId: other, full: { name: "copper-3d-1.1.0-from-aaaaaaaaaaaa.cfupdate", bytes: 1, sha256: id },
        rollout: { initial: 25, stages: [{ percent: 100, at: "2028-01-01T00:00Z" }], monitor: scheduled.rollout.monitor }
    };
    const signature = sign(null, Buffer.from(JSON.stringify(release)), key).toString("base64");
    const announcement = write("3d-" + id + ".json", JSON.stringify({ release, signature }));
    const cli = (...args) => execFileSync(process.execPath, [join(__dirname, "game-monitor.js"), ...args], {
        encoding: "utf8", stdio: "pipe"
    });
    const source = [announcement, "--preset", preset, "--channel", "beta"];
    const authorization = join(dir, "authorization.json");
    const authorize = file => cli("sign-rollback", ...source, "--sign-key", file, "--out", authorization);
    assert.throws(() => authorize(keyFile("wrong.cfkey").path), /does not match/);
    assert.doesNotMatch(authorize(path), /PRIVATE KEY/);
    const order = JSON.parse(readFileSync(authorization, "utf8"));
    assert.deepEqual(Object.keys(order).sort(), ["id", "signature"]);
    assert.ok(verifyRollback(publicKey, order.id, order.signature));
    assert.throws(() => authorize(path), /already exists/);
    rmSync(path);

    const registration = JSON.parse(cli("register", ...source, "--db", file));
    assert.equal(registration.id, order.id);
    const rollback = (target, proof) => cli("rollback", "--id", target, "--authorization", proof, "--db", file);
    assert.throws(() => rollback(other, authorization), /for this rollout ID/);
    assert.throws(() => rollback(order.id, write("oversized", "a".repeat(513))), /Invalid rollback authorization/);
    assert.throws(() => rollback(order.id, write("invalid", JSON.stringify({ id: order.id, signature }))), /Invalid rollback authorization/);
    assert.equal(JSON.parse(cli("status", "--db", file))[0].state, "active");
    const result = JSON.parse(rollback(order.id, authorization));
    assert.equal(result.state, "rollback");
    assert.equal(result.rollbackSignature, order.signature);
});
