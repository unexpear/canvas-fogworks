/**
 * @module game-monitor
 * @description Self-hosted rollout health service. Players receive aggregate health and signed rollback orders. Operators control the local database.
 */
const { DatabaseSync } = require("node:sqlite");
const { createServer } = require("node:http");
const { lstatSync } = require("node:fs");
const { resolve } = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { readBounded } = require("../src/electron/readBounded");
const { writeRollbackOrder, verifyRollback } = require("../src/runtime/rollbackOrder");

const idPattern = /^[a-f0-9]{64}$/;
function monitorDatabase(file, create = false, clock = Date.now) {
    if (!file) throw new Error("Supply --db with a private SQLite filename outside the published site.");
    const location = resolve(file);
    const existing = lstatSync(location, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw new Error("Choose a regular monitor database file.");
    if (!existing && !create) throw new Error("Register a signed announcement in this database first.");
    const db = new DatabaseSync(location, { enableDoubleQuotedStringLiterals: false });
    db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON");
    // A status request can advance an expired hold. Serialize this with
    // incoming reports and operator commands, even from a second process.
    function transaction(work) {
        db.exec("BEGIN IMMEDIATE");
        try {
            const result = work();
            db.exec("COMMIT");
            return result;
        } catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    try {
        transaction(() => {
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
            // Preserve existing releases, receipts and holds on upgrade.
            const columns = db.prepare("PRAGMA table_info(releases)").all();
            if (!columns.length) throw new Error("Register a signed announcement in this database first.");
            if (!columns.some(column => column.name === "resumes")) db.exec(`
                ALTER TABLE releases ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE releases ADD COLUMN resumeAt INTEGER;
                ALTER TABLE releases ADD COLUMN rollbackSignature TEXT;`);
            // Even an older admin CLI must not resume a revoked release.
            db.exec(`CREATE TRIGGER IF NOT EXISTS keep_rollback BEFORE UPDATE OF state ON releases
                WHEN OLD.state='rollback' AND NEW.state!='rollback'
                BEGIN SELECT RAISE(ABORT, 'This release has been rolled back.'); END;`);
        });
    } catch (error) { db.close(); throw error; }
    function lookup(id) {
        const row = db.prepare("SELECT * FROM releases WHERE id = ?").get(id);
        return row && { ...row, config: JSON.parse(row.config) };
    }
    function resume(id, automatic) {
        db.prepare(`UPDATE releases SET state='active',epoch=epoch+1,triggerFailures=0,
            resumeAt=NULL,resumes=resumes+? WHERE id=?`).run(Number(automatic), id);
    }
    function current(row, now) {
        if (row?.state !== "automatic" || row.resumeAt === null || now < row.resumeAt) return row;
        resume(row.id, true);
        return lookup(row.id);
    }
    function snapshot(row) {
        if (!row) return null;
        const { id, epoch, state, healthy, failed, triggerFailures, resumes, resumeAt, rollbackSignature } = row;
        const { sampleSize } = row.config.rollout.monitor;
        const window = db.prepare(`SELECT COUNT(*) AS recent, COALESCE(SUM(failed),0) AS recentFailed
            FROM (SELECT failed FROM outcomes WHERE id=? AND epoch=? ORDER BY seq DESC LIMIT ?)`)
            .get(id, epoch, sampleSize);
        return { id, epoch, state, healthy, failed, triggerFailures, ...window, resumes,
            ...(resumeAt !== null && { resumeAt }), ...(state === "rollback" && { rollbackSignature }) };
    }
    return {
        close: () => db.close(),
        register(config) {
            transaction(() => {
                const data = JSON.stringify(config);
                db.prepare("INSERT INTO releases(id,config) VALUES(?,?) ON CONFLICT(id) DO NOTHING").run(config.id, data);
                const previous = lookup(config.id).config;
                const next = JSON.parse(data);
                if (isDeepStrictEqual(previous, next)) return;
                // Only re-registration of the same verified announcement can
                // supply an earlier registration's missing public key.
                if (!Object.hasOwn(previous, "publicKey") && next.publicKey &&
                    isDeepStrictEqual({ ...previous, publicKey: next.publicKey }, next)) {
                    db.prepare("UPDATE releases SET config=? WHERE id=?").run(data, config.id);
                } else throw new Error("Rollout configuration mismatch.");
            });
        },
        list() {
            return transaction(() => {
                const now = clock();
                return db.prepare("SELECT * FROM releases ORDER BY rowid").all().map(row => {
                    const config = JSON.parse(row.config);
                    return { ...config, ...snapshot(current({ ...row, config }, now)) };
                });
            });
        },
        path(id) {
            const row = lookup(id);
            return row && new URL(row.config.url).pathname;
        },
        status: id => transaction(() => snapshot(current(lookup(id), clock()))),
        command(id, action, signature) {
            return transaction(() => {
                const row = lookup(id);
                if (!row) throw new Error("Unknown rollout ID.");
                if (action === "rollback") {
                    if (!row.config.publicKey) throw new Error("Register the original signed announcement again to add its public key.");
                    if (!verifyRollback(row.config.publicKey, id, signature)) throw new Error("Invalid rollback authorization.");
                    if (row.state === "rollback") return snapshot(row);
                    db.prepare("UPDATE releases SET state='rollback',resumeAt=NULL,rollbackSignature=? WHERE id=?").run(signature, id);
                } else if (row.state === "rollback") {
                    throw new Error("This release has been rolled back. Publish a new release.");
                } else if (action === "pause" && (row.state === "active" || row.state === "automatic")) {
                    db.prepare("UPDATE releases SET state='manual',resumeAt=NULL,triggerFailures=0 WHERE id=?").run(id);
                } else if (action === "resume" && (row.state === "manual" || row.state === "automatic")) {
                    resume(id, false);
                } else throw new Error("Check current rollout status before changing it.");
                return snapshot(lookup(id));
            });
        },
        report(id, { receipt, epoch, outcome }) {
            return transaction(() => {
                const now = clock();
                const row = current(lookup(id), now);
                if (!row || row.epoch !== epoch || row.state === "rollback") return false;
                const failed = Number(outcome === "failed");
                const inserted = db.prepare(`INSERT INTO outcomes(id,receipt,epoch,failed)
                    VALUES(?,?,?,?) ON CONFLICT(id,receipt) DO NOTHING`).run(id, receipt, epoch, failed);
                if (!inserted.changes) return true;
                db.prepare("UPDATE releases SET healthy=healthy+?,failed=failed+? WHERE id=?").run(1-failed, failed, id);
                const { sampleSize, failurePercent, resume: policy } = row.config.rollout.monitor;
                const deadline = policy && row.resumes < policy.maxAttempts ? now + policy.minutes * 60000 : null;
                if (row.state === "active") {
                    const { recent, recentFailed } = snapshot(row);
                    if (recent === sampleSize && recentFailed * 100 >= sampleSize * failurePercent) {
                        db.prepare("UPDATE releases SET state='automatic',triggerFailures=?,resumeAt=? WHERE id=?")
                            .run(recentFailed, deadline, id);
                    }
                } else if (row.state === "automatic" && row.resumeAt !== null && failed) {
                    // In-flight attempts can finish during the hold. Retries
                    // of a receipt never move the deadline.
                    db.prepare("UPDATE releases SET resumeAt=? WHERE id=?").run(Math.max(row.resumeAt, deadline), id);
                }
                return true;
            });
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

async function authorization(file, id) {
    if (!file || !lstatSync(file).isFile()) throw new Error("Supply a signed order file with --authorization.");
    let order;
    try { order = JSON.parse(await readBounded(file, 512)); }
    catch { throw new Error("Invalid rollback authorization file."); }
    if (!order || order.id !== id || Object.keys(order).length !== 2 || typeof order.signature !== "string") {
        throw new Error("Choose a signed rollback order for this rollout ID.");
    }
    return order.signature;
}

async function main([action, ...args]) {
    const signing = action === "sign-rollback";
    const file = (action === "register" || signing) && args.shift();
    const flags = {
        register: ["--db", "--preset", "--channel"], serve: ["--db", "--port"], status: ["--db"],
        pause: ["--db", "--id"], resume: ["--db", "--id"],
        "sign-rollback": ["--preset", "--channel", "--sign-key", "--out"],
        rollback: ["--db", "--id", "--authorization"]
    };
    if (!Object.hasOwn(flags, action)) throw new Error("Choose register, serve, status, pause, resume, sign-rollback or rollback.");
    const options = new Map();
    while (args.length) {
        const flag = args.shift(), value = args.shift();
        if (!flags[action].includes(flag) || options.has(flag) || !value || value.startsWith("--")) {
            throw new Error("Invalid or repeated game monitor option.");
        }
        options.set(flag, value);
    }
    let config;
    if (action === "register" || signing) {
        if (!file || !options.has("--preset")) throw new Error("Choose a signed announcement and matching --preset.");
        const { withExporter, loadPreset, channelBranding } = require("./package-game");
        const branding = channelBranding(loadPreset(options.get("--preset")).branding, options.get("--channel"));
        config = await withExporter(exporter => exporter.monitorRegistration(file, branding));
        if (signing) {
            const key = options.get("--sign-key"), out = options.get("--out");
            if (!key || !out) throw new Error("Supply --sign-key and --out to authorize a rollback.");
            const { readUpdateKey, verificationKey } = require("../src/electron/updateKeys");
            const privateKey = await readUpdateKey(key);
            if (verificationKey(privateKey) !== config.publicKey) throw new Error("The signing key does not match this release.");
            await writeRollbackOrder(out, privateKey, config.id);
            console.log("Saved rollback authorization for " + config.id + " to " + out);
            return;
        }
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
            const signature = action === "rollback" ? await authorization(options.get("--authorization"), id) : undefined;
            console.log(JSON.stringify(store.command(id, action, signature), null, 2));
        }
    } finally { if (!running) store.close(); }
}

if (require.main === module) {
    process.umask(0o077);
    main(process.argv.slice(2)).catch(error => {
        console.error(error.message + "\nUsage: npm run game:monitor -- register announcement.json --preset file.json [--channel name] --db private.sqlite\n" +
            "       npm run game:monitor -- serve|status|pause|resume --db private.sqlite [--port 8787 | --id rollout-id]\n" +
            "       npm run game:monitor -- sign-rollback announcement.json --preset file.json [--channel name] --sign-key private.cfkey --out order.json\n" +
            "       npm run game:monitor -- rollback --db private.sqlite --id rollout-id --authorization order.json");
        process.exitCode = 1;
    });
}
module.exports = { monitorDatabase, monitorServer, main };
