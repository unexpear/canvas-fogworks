/**
 * @module GameRollout
 * @description Validate the editor, CLI and signed feed's cumulative update schedule at UTC minute precision.
 */

export type RolloutStage = { percent: number; at: string };
export type GameRollout = { initial: number; stages: readonly RolloutStage[] };
export const MAX_ROLLOUT_STAGES = 7;

function fields(value: unknown, a: string, b: string): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).length !== 2 || !Object.prototype.hasOwnProperty.call(value, a) ||
        !Object.prototype.hasOwnProperty.call(value, b)) {
        throw new Error("Invalid staged rollout settings.");
    }
    return value as Record<string, unknown>;
}

export function utcMinute(ms: number): string {
    return new Date(ms).toISOString().slice(0, 16) + "Z";
}

/** Every immutable announcement must eventually reach everyone, even with zero initial recipients. */
export function parseRollout(input: unknown): GameRollout {
    const { initial, stages } = fields(input, "initial", "stages");
    if (typeof initial !== "number" || !Number.isInteger(initial) || initial < 0 || initial >= 100) {
        throw new Error("Initial rollout must be a whole percentage from 0 to 99.");
    }
    if (!Array.isArray(stages) || stages.length < 1 || stages.length > MAX_ROLLOUT_STAGES) {
        throw new Error(`Choose 1–${MAX_ROLLOUT_STAGES} dated rollout stages.`);
    }
    let previous = initial, last = "";
    const schedule = Array.from(stages, value => {
        const { at, percent } = fields(value, "at", "percent");
        if (typeof at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(at) ||
            !Number.isFinite(Date.parse(at)) || utcMinute(Date.parse(at)) !== at || at <= last) {
            throw new Error("Rollout times must increase. Use UTC dates like 2027-01-03T16:00Z.");
        }
        if (typeof percent !== "number" || !Number.isInteger(percent) || percent <= previous || percent > 100) {
            throw new Error("Increase the rollout percentage at each stage, up to 100%.");
        }
        previous = percent;
        last = at;
        return { percent, at };
    });
    if (previous !== 100) throw new Error("The final rollout stage must reach 100%.");
    return { initial, stages: schedule };
}

export function parseRolloutFlag(value: string): GameRollout {
    const [initial, ...steps] = value.split(",");
    if (!/^\d{1,2}$/.test(initial)) throw new Error("Start the rollout with a percentage from 0 to 99.");
    return parseRollout({ initial: Number(initial), stages: steps.map(step => {
        const match = /^(\d{1,3})@(.+)$/.exec(step);
        if (!match) throw new Error("Use --rollout 10,50@2027-01-02T16:00Z,100@2027-01-03T16:00Z.");
        return { percent: Number(match[1]), at: match[2] };
    }) });
}

/** Bucket numbers are zero-based. A player stays eligible as each successive group joins. */
export function waitUntil(plan: GameRollout, bucket: number, now: number): string | undefined {
    if (bucket < plan.initial) return;
    const stage = plan.stages.find(({ percent }) => bucket < percent);
    if (!stage) throw new Error("No rollout stage for this player.");
    if (now < Date.parse(stage.at)) return stage.at;
}

export function rolloutSummary(plan: GameRollout, now = Date.now()): string {
    const current = plan.stages.reduce((p, s) => Date.parse(s.at) <= now ? s.percent : p, plan.initial);
    const future = plan.stages.filter(s => Date.parse(s.at) > now)
        .map(s => `${s.percent}% on ${s.at.replace("T", " ").replace("Z", " UTC")}`);
    return "Staged rollout · " + [current + "% now", ...future].join(" → ");
}
