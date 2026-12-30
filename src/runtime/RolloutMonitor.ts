/**
 * @module RolloutMonitor
 * @description Read health from the release's own channel. Only the publisher can sign a permanent withdrawal.
 */
import { createHash, randomBytes } from "node:crypto";
import { updateFeedUrl, type UpdateFeed } from "../core/export/ExportPresets";
import { request, type Announcement } from "./GameFeed";

const { verifyRollback } = require("./rollbackOrder");

export type MonitorState = "active" | "automatic" | "manual" | "rollback";
export interface MonitorSnapshot {
    id: string;
    epoch: number;
    state: MonitorState;
    healthy: number;
    failed: number;
    recent: number;
    recentFailed: number;
    triggerFailures: number;
    resumes?: number;
    resumeAt?: number;
    rollbackSignature?: string;
}

export function monitorId(release: Announcement) {
    if (!release.rollout?.monitor) throw new Error("Choose an update with rollout monitoring enabled.");
    // The same canonical serialization as the signature covers the channel,
    // payload, predecessor, target, schedule and policy.
    return createHash("sha256").update(JSON.stringify(release)).digest("hex");
}

export function monitorUrl(feed: UpdateFeed, id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid rollout ID.");
    return new URL("rollouts/" + id, updateFeedUrl(feed));
}

export async function readMonitor(feed: UpdateFeed, release: Announcement, signal: AbortSignal,
                                  fetcher = fetch): Promise<MonitorSnapshot> {
    const id = monitorId(release);
    const url = monitorUrl(feed, id);
    // Require a fresh response. A proxy replaying last week's "active"
    // decision must never reactivate an already paused release.
    const check = randomBytes(16).toString("hex");
    url.searchParams.set("check", check);
    const bytes = await request(url, 2048, signal, fetcher, false, 3500);
    if (!bytes) throw new Error("Rollout monitor unavailable.");
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const { state, epoch, healthy, failed, recent, recentFailed, triggerFailures } = data;
    const { sampleSize, failurePercent, resume } = release.rollout!.monitor!;
    const { resumes = 0, resumeAt, rollbackSignature } = data;
    if (data.id !== id || data.check !== check || !["active", "automatic", "manual", "rollback"].includes(state) ||
        !Number.isSafeInteger(resumes) || resumes < 0 || resumes > (resume?.maxAttempts ?? 0) || resumes >= epoch ||
        (resume && data.resumes === undefined) ||
        (resumeAt !== undefined && (!Number.isSafeInteger(resumeAt) || resumeAt <= 0 || resumeAt > 8640000000000000)) ||
        ((state === "automatic" && resumes < (resume?.maxAttempts ?? 0)) !== (resumeAt !== undefined)) ||
        (state === "rollback" ? !verifyRollback(feed.publicKey, id, rollbackSignature) : rollbackSignature !== undefined) ||
        ![epoch, healthy, failed, recent, recentFailed, triggerFailures].every(v => Number.isSafeInteger(v) && v >= 0) ||
        epoch < 1 || recent > sampleSize || recentFailed > recent || recentFailed > failed ||
        recent - recentFailed > healthy || triggerFailures > sampleSize ||
        (state === "active" && (triggerFailures || (recent === sampleSize && recentFailed * 100 >= failurePercent * sampleSize)))) {
        throw new Error("Invalid or stale rollout monitor response.");
    }
    return { id, state, epoch, healthy, failed, recent, recentFailed, triggerFailures, resumes, resumeAt, rollbackSignature };
}
