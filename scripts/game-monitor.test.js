/** @module game-monitor.test @description Exercise real local HTTP requests, SQLite persistence and operator changes. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { monitorDatabase, monitorServer } = require("./game-monitor");

const id = "a".repeat(64), other = "b".repeat(64);
const config = { id, url: "https://example.org/game/beta/rollouts/" + id,
    rollout: { monitor: { sampleSize: 4, failurePercent: 50 } } };
function start(t) {
    const dir = mkdtempSync(join(tmpdir(), "monitor-"));
    const file = join(dir, "health.sqlite");
    const store = monitorDatabase(file, true);
    store.register(config);
    t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 4 }); });
    return { store, file };
}
const event = (failed, epoch = 1) => ({ epoch, receipt: randomBytes(32).toString("hex"), outcome: failed ? "failed" : "healthy" });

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

test("only the registered channel accepts bounded anonymous outcomes, never operator commands", async t => {
    const { store } = start(t);
    const server = monitorServer(store);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const url = base + new URL(config.url).pathname;
    const send = (data, path = url) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data) }).then(r => r.status);
    try {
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
    } finally { await new Promise(done => server.close(done)); }
});
