/**
 * @module game-monitor
 * @description Self-hosted rollout health service. Operator commands use the local SQLite database. Players see only a release's aggregate status.
 */
const { DatabaseSync } = require("node:sqlite");
const { createServer } = require("node:http");
const { lstatSync } = require("node:fs");
const { resolve } = require("node:path");

const idPattern = /^[a-f0-9]{64}$/;
function monitorDatabase(file, create = false) {
    if (!file) throw new Error("Supply --db with a private SQLite filename outside the published site.");
    const location = resolve(file);
    const existing = lstatSync(location, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw new Error("Choose a regular monitor database file.");
    if (!existing && !create) throw new Error("Register a signed announcement in this database first.");
    const db = new DatabaseSync(location, { enableDoubleQuotedStringLiterals: false });
    db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON");
    if (create) db.exec(`
        CREATE TABLE IF NOT EXISTS releases (
            id TEXT PRIMARY KEY, config TEXT NOT NULL, epoch INTEGER DEFAULT 1,
            state TEXT DEFAULT 'active', healthy INTEGER DEFAULT 0, failed INTEGER DEFAULT 0,
            triggerFailures INTEGER DEFAULT 0
        ) STRICT;
        CREATE TABLE IF NOT EXISTS outcomes (
            seq INTEGER PRIMARY KEY, id TEXT NOT NULL REFERENCES releases(id),
            receipt TEXT NOT NULL, epoch INTEGER NOT NULL, failed INTEGER NOT NULL,
            UNIQUE(id,receipt)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS recent ON outcomes(id,epoch,seq);`);
    // The pause becomes visible in the same transaction as the report
    // that crosses the threshold. Two monitor processes may share this DB.
    function transaction(work, write = false) {
        db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
        try {
            const result = work();
            db.exec("COMMIT");
            return result;
        } catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    function lookup(id) {
        const row = db.prepare("SELECT * FROM releases WHERE id = ?").get(id);
        return row && { ...row, config: JSON.parse(row.config) };
    }
    function snapshot(row) {
        if (!row) return null;
        const { id, epoch, state, healthy, failed, triggerFailures } = row;
        const { sampleSize } = row.config.rollout.monitor;
        const window = db.prepare(`SELECT COUNT(*) AS recent, COALESCE(SUM(failed),0) AS recentFailed
            FROM (SELECT failed FROM outcomes WHERE id=? AND epoch=? ORDER BY seq DESC LIMIT ?)`)
            .get(id, epoch, sampleSize);
        return { id, epoch, state, healthy, failed, triggerFailures, ...window };
    }
    return {
        close: () => db.close(),
        register(config) {
            const data = JSON.stringify(config);
            db.prepare("INSERT INTO releases(id,config) VALUES(?,?) ON CONFLICT(id) DO NOTHING").run(config.id, data);
            if (JSON.stringify(lookup(config.id).config) !== data) throw new Error("Rollout configuration mismatch.");
        },
        list() {
            return transaction(() => db.prepare("SELECT * FROM releases ORDER BY rowid").all().map(row => {
                const config = JSON.parse(row.config);
                return { ...config, ...snapshot({ ...row, config }) };
            }));
        },
        path(id) {
            const row = lookup(id);
            return row && new URL(row.config.url).pathname;
        },
        status: id => transaction(() => snapshot(lookup(id))),
        command(id, action) {
            return transaction(() => {
                const row = lookup(id);
                if (!row) throw new Error("Unknown rollout ID.");
                if (action === "pause" && row.state === "active") {
                    db.prepare("UPDATE releases SET state='manual' WHERE id=?").run(id);
                } else if (action === "resume" && row.state !== "active") {
                    // Retain total outcomes but start a fresh observation window.
                    db.prepare("UPDATE releases SET state='active',epoch=epoch+1,triggerFailures=0 WHERE id=?").run(id);
                } else throw new Error("Check current rollout status before changing it.");
                return snapshot(lookup(id));
            }, true);
        },
        report(id, { receipt, epoch, outcome }) {
            return transaction(() => {
                const row = lookup(id);
                if (!row || row.epoch !== epoch) return false;
                const failed = Number(outcome === "failed");
                const inserted = db.prepare(`INSERT INTO outcomes(id,receipt,epoch,failed)
                    VALUES(?,?,?,?) ON CONFLICT(id,receipt) DO NOTHING`).run(id, receipt, epoch, failed);
                if (!inserted.changes) return true;
                db.prepare("UPDATE releases SET healthy=healthy+?,failed=failed+? WHERE id=?").run(1-failed, failed, id);
                if (row.state === "active") {
                    const { sampleSize, failurePercent } = row.config.rollout.monitor;
                    const { recent, recentFailed } = snapshot(row);
                    if (recent === sampleSize && recentFailed * 100 >= sampleSize * failurePercent) {
                        db.prepare("UPDATE releases SET state='automatic',triggerFailures=? WHERE id=?").run(recentFailed, id);
                    }
                }
                return true;
            }, true);
        }
    };
}

/** Terminate TLS at the feed's reverse proxy. Forward only the registered
 * paths, preserve the query, disable caching and rate-limit anonymous POSTs. */
function monitorServer(store) {
    const server = createServer({ maxHeaderSize: 4096, requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
        function send(code, body) {
            res.writeHead(code, { "Cache-Control": "no-store", "Content-Type": "application/json",
                "X-Content-Type-Options": "nosniff" });
            res.end(body && JSON.stringify(body));
        }
        try {
            const match = /\/rollouts\/([a-f0-9]{64})(?:\?check=([a-f0-9]{32}))?$/.exec(req.url);
            if (!match || req.url.split("?")[0] !== store.path(match[1])) return send(404);
            const [, id, check] = match;
            if (req.method === "GET") return send(200, { ...store.status(id), check });
            if (req.method !== "POST" || check) return send(405);
            if (req.headers["content-type"] !== "application/json") return send(415);
            if (Number(req.headers["content-length"]) > 256) return send(413);
            let size = 0;
            const chunks = [];
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 256) return send(413);
                chunks.push(chunk);
            }
            let data;
            try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
            catch { return send(400); }
            if (!data || Object.keys(data).length !== 3 || !Number.isSafeInteger(data.epoch) || data.epoch < 1 ||
                typeof data.receipt !== "string" || !idPattern.test(data.receipt) || !["healthy", "failed"].includes(data.outcome)) {
                return send(400);
            }
            send(store.report(id, data) ? 204 : 409);
        } catch { if (!res.headersSent) send(503); }
    });
    server.maxConnections = 128;
    return server;
}

async function main([action, ...args]) {
    const file = action === "register" && args.shift();
    const flags = { register: ["--preset", "--channel"], serve: ["--port"], status: [], pause: ["--id"], resume: ["--id"] };
    if (!Object.hasOwn(flags, action)) throw new Error("Choose register, serve, status, pause or resume.");
    const options = new Map();
    while (args.length) {
        const flag = args.shift(), value = args.shift();
        if (!["--db", ...flags[action]].includes(flag) || options.has(flag) || !value || value.startsWith("--")) {
            throw new Error("Invalid or repeated game monitor option.");
        }
        options.set(flag, value);
    }
    let config;
    if (action === "register") {
        if (!file || !options.has("--preset")) throw new Error("Choose a signed announcement and matching --preset.");
        const { withExporter, loadPreset, channelBranding } = require("./package-game");
        const branding = channelBranding(loadPreset(options.get("--preset")).branding, options.get("--channel"));
        config = await withExporter(exporter => exporter.monitorRegistration(file, branding));
    }
    const store = monitorDatabase(options.get("--db"), !!config);
    let running = false;
    try {
        if (config) {
            store.register(config);
            console.log(JSON.stringify({ ...config, ...store.status(config.id) }, null, 2));
        } else if (action === "serve") {
            const port = Number(options.get("--port") ?? 8787);
            if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid monitor port.");
            const server = monitorServer(store);
            await new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", ok));
            running = true;
            console.log("Listening on 127.0.0.1:" + port + ". Forward the registered HTTPS paths without caching.");
        } else if (action === "status") console.log(JSON.stringify(store.list(), null, 2));
        else {
            const id = options.get("--id");
            if (!idPattern.test(id)) throw new Error("Supply the complete rollout ID with --id.");
            console.log(JSON.stringify(store.command(id, action), null, 2));
        }
    } finally { if (!running) store.close(); }
}

if (require.main === module) {
    process.umask(0o077);
    main(process.argv.slice(2)).catch(error => {
        console.error(error.message + "\nUsage: npm run game:monitor -- register announcement.json --preset file.json [--channel name] --db private.sqlite\n" +
            "       npm run game:monitor -- serve|status|pause|resume --db private.sqlite [--port 8787 | --id rollout-id]");
        process.exitCode = 1;
    });
}
module.exports = { monitorDatabase, monitorServer, main };
