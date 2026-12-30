/**
 * @module GamePatch
 * @description Produce and apply bounded binary deltas between a verified game and a complete desktop content update.
 */
import { createHash } from "node:crypto";
import type { SaveBuild } from "../electron/SaveCompatibility";
import { gameUpdatePayload, readGameUpdate, UPDATE_LIMIT } from "./GameUpdate";

export const PATCH_LIMIT = UPDATE_LIMIT;

// v1: magic, SHA-256 of the remaining bytes, previous game ID, SHA-256 of the
// reconstructed .cfupdate, its uint32 LE length, and a sequence of operations.
// Each starts with a signed int32 LE length. Positive means literal bytes follow.
// Negative means copy from a uint32 LE offset in the immutable previous payload.
const MAGIC = Buffer.from("CFPATCH\x01");
const BASE_ID = MAGIC.length + 32;
const RESULT_DIGEST = BASE_ID + 32;
const RESULT_SIZE = RESULT_DIGEST + 32;
const COMMANDS = RESULT_SIZE + 4;
const MAX_COMMANDS = 262144;
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest();
const view = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength);

export function isGamePatch(bytes: Uint8Array): boolean {
    return bytes instanceof Uint8Array && view(bytes).subarray(0, MAGIC.length).equals(MAGIC);
}

function sourceBytes(build: SaveBuild) {
    const { gameId, data, payloads } = gameUpdatePayload(build);
    // The manifest commits to each stream's length and digest. gameUpdatePayload
    // validates every stream and orders them by manifest, independent of disk order.
    return { gameId, bytes: payloads.length ? Buffer.concat([data, ...payloads]) : data };
}

function verifyTarget(previous: SaveBuild, gameId: string, bytes: Uint8Array) {
    const update = readGameUpdate(bytes);
    if (update.mode !== previous.mode || update.fromGameId !== gameId) {
        throw new Error("This game patch requires a different starting build or player mode.");
    }
}

// Index one anchor every 128 bytes and look for matching runs in the target.
// A single candidate per bucket bounds time on repetitive or deliberately noisy
// assets. Collisions lose compression only. Copies always compare actual bytes.
// Extending both ways lets a match start anywhere after an insertion or deletion.
function encode(source: Buffer, target: Buffer, patch: Buffer): number {
    const stride = 128, minimum = 16;
    let buckets = 64;
    while (buckets * stride < 2 * source.length) buckets *= 2;
    const index = new Uint32Array(buckets);
    const sourceView = new DataView(source.buffer, source.byteOffset, source.length);
    const targetView = new DataView(target.buffer, target.byteOffset, target.length);
    function bucket(data: DataView, at: number) {
        const word = Math.imul(data.getUint32(at, true), 0x9e3779b1) ^ data.getUint32(at + 12, true);
        return (word ^ (word >>> 16)) & (buckets - 1);
    }
    for (let i = 0; i + minimum <= source.length; i += stride) {
        const key = bucket(sourceView, i);
        if (!index[key]) index[key] = i + 1;
    }

    let cursor = COMMANDS, commands = 0, pending = 0;
    function literal(until: number) {
        if (pending === until) return;
        cursor = patch.writeInt32LE(until - pending, cursor);
        cursor += target.copy(patch, cursor, pending, until);
        commands++;
    }

    // Leave space for one final literal if exceptionally fragmented content
    // reaches the operation budget. A match saves at least 16 bytes for <=12
    // bytes of instructions, so the all-literal encoding bounds the output.
    for (let i = 0; i + minimum <= target.length && commands + 3 <= MAX_COMMANDS;) {
        let start = index[bucket(targetView, i)] - 1;
        let length = 0;
        if (start >= 0) {
            const limit = Math.min(target.length - i, source.length - start);
            while (length < limit && target[i + length] === source[start + length]) length++;
        }
        if (length < minimum) {
            // Probe every byte near edits. Skip faster across replaced assets.
            // A step coprime to the stride still visits every source alignment.
            i += i - pending > 4096 ? 5 : 1;
            continue;
        }
        const end = i + length;
        while (i > pending && start > 0 && target[i - 1] === source[start - 1]) { i--; start--; }
        literal(i);
        cursor = patch.writeInt32LE(i - end, cursor);
        cursor = patch.writeUInt32LE(start, cursor);
        commands++;
        i = pending = end;
    }
    literal(target.length);
    return cursor;
}

/** Build one deterministic patch for the exact starting game. A full update
 * can be smaller when the new game shares little data with the old build. */
export function createGamePatch(previous: SaveBuild, updateBytes: Uint8Array): Buffer {
    if (!(updateBytes instanceof Uint8Array) || updateBytes.length + COMMANDS + 4 > PATCH_LIMIT) {
        throw new Error("Invalid game patch target size.");
    }
    const source = sourceBytes(previous);
    verifyTarget(previous, source.gameId, updateBytes);
    const target = view(updateBytes);
    const patch = Buffer.alloc(COMMANDS + target.length + 4);
    MAGIC.copy(patch);
    patch.write(source.gameId, BASE_ID, "hex");
    digest(target).copy(patch, RESULT_DIGEST);
    patch.writeUInt32LE(target.length, RESULT_SIZE);
    const end = encode(source.bytes, target, patch);
    digest(patch.subarray(BASE_ID, end)).copy(patch, MAGIC.length);
    return Buffer.from(patch.subarray(0, end));
}

function replay(input: Buffer, size: number, copy?: { source: Buffer; output: Buffer }) {
    let at = COMMANDS, written = 0, commands = 0, requiredSourceBytes = 0;
    while (at < input.length) {
        if (at + 4 > input.length || ++commands > MAX_COMMANDS) throw new Error("Invalid game patch operation list.");
        const signed = input.readInt32LE(at);
        at += 4;
        const length = Math.abs(signed);
        if (!length || written + length > size) throw new Error("Invalid game patch operation length.");
        if (signed > 0) {
            if (at + length > input.length) throw new Error("Truncated game patch data.");
            if (copy) input.copy(copy.output, written, at, at + length);
            at += length;
        } else {
            if (at + 4 > input.length) throw new Error("Truncated game patch offset.");
            const offset = input.readUInt32LE(at);
            at += 4;
            requiredSourceBytes = Math.max(requiredSourceBytes, offset + length);
            if (requiredSourceBytes > (copy?.source.length ?? UPDATE_LIMIT)) throw new Error("Game patch copy exceeds the starting build.");
            if (copy) copy.source.copy(copy.output, written, offset, offset + length);
        }
        written += length;
    }
    if (written !== size) throw new Error("Incomplete game patch.");
    return requiredSourceBytes;
}

/** Validate the envelope and instructions without needing a copy of the
 * predecessor. Only replay against that predecessor can verify the result. */
export function inspectGamePatch(patch: Uint8Array) {
    if (!(patch instanceof Uint8Array) || patch.length > PATCH_LIMIT || patch.length <= COMMANDS) {
        throw new Error("Invalid game patch size.");
    }
    if (!isGamePatch(patch)) throw new Error("Unsupported game patch format or version.");
    const input = view(patch);
    if (!digest(input.subarray(BASE_ID)).equals(input.subarray(MAGIC.length, BASE_ID))) {
        throw new Error("Game patch checksum mismatch.");
    }
    const size = input.readUInt32LE(RESULT_SIZE);
    if (!size || size > UPDATE_LIMIT) throw new Error("Invalid game patch target size.");
    return { fromGameId: input.toString("hex", BASE_ID, RESULT_DIGEST),
        resultSha256: input.toString("hex", RESULT_DIGEST, RESULT_SIZE),
        resultBytes: size, requiredSourceBytes: replay(input, size) };
}

/** No files are changed. The result goes through the full update reader and
 * the caller's ordinary version, title and activation checks before installation. */
export function applyGamePatch(previous: SaveBuild, patch: Uint8Array): Buffer {
    const info = inspectGamePatch(patch);
    const source = sourceBytes(previous);
    if (info.fromGameId !== source.gameId) {
        throw new Error("This game patch requires a different starting build.");
    }
    if (info.requiredSourceBytes > source.bytes.length) throw new Error("Game patch copy exceeds the starting build.");
    const result = Buffer.alloc(info.resultBytes);
    replay(view(patch), result.length, { source: source.bytes, output: result });
    if (digest(result).toString("hex") !== info.resultSha256) {
        throw new Error("Reconstructed game update checksum mismatch.");
    }
    verifyTarget(previous, source.gameId, result);
    return result;
}
