/**
 * @module RuntimeAudio
 * @description User-unlocked Web Audio playback with bounded voices, decoded buffers and cancellation across runtime stops.
 */
import type { SoundRequest } from "../core/runtime/GameplaySession";

const MAX_VOICES = 32;
const MAX_CUES = 32;
const MAX_CUE_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_DECODES = 4;

interface Cue {
    buffer: AudioBuffer;
    bytes: number;
    users: number;
}

export class RuntimeAudio {
    private context: AudioContext | null = null;
    private readonly buffers = new Map<string, Cue>();
    private cachedBytes = 0;
    private readonly pending = new Map<string, Promise<AudioBuffer>>();
    private decoding = 0;
    private readonly waiting: Array<() => void> = [];
    private readonly voices = new Map<AudioBufferSourceNode, () => void>();
    private starting = 0;
    private epoch = 0;
    private unlocking: Promise<void> = Promise.resolve();

    constructor(private readonly report: (message: string) => void) {}

    /** Resolves true only when the context is running. A suspended context waits for a later gesture. */
    unlock(): Promise<boolean> {
        try {
            const context = this.context ??= new AudioContext();
            this.unlocking = context.resume().catch(error => {
                if (this.context === context) this.report(`Audio unavailable: ${String(error)}`);
            });
        } catch (error) { this.report(`Audio unavailable: ${String(error)}`); }
        return this.unlocking.then(() => this.context?.state === "running", () => false);
    }

    private async decode(context: AudioContext, source: string, epoch: number): Promise<AudioBuffer> {
        // Reserve a slot before expanding the base64. Stop can cancel queued requests,
        // but the browser still owns any decode already in progress.
        while (this.decoding >= MAX_DECODES) {
            await new Promise<void>(resume => this.waiting.push(resume));
            if (epoch !== this.epoch) throw new Error("Playback stopped.");
        }
        this.decoding++;
        try {
            const raw = atob(source.slice(source.indexOf(",") + 1));
            const data = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
            return await context.decodeAudioData(data.buffer);
        } finally {
            this.decoding--;
            this.waiting.shift()?.();
        }
    }

    /** Share a decode without retaining failed promises or deleting a newer run's work. */
    private request(context: AudioContext, source: string, epoch: number): Promise<AudioBuffer> {
        const pending = this.pending.get(source);
        if (pending) return pending;
        const job = this.decode(context, source, epoch).finally(() => {
            if (this.pending.get(source) === job) this.pending.delete(source);
        });
        this.pending.set(source, job);
        return job;
    }

    /** Active voices pin their buffer. Reclaim idle cues in least-recently-used order. */
    private acquire(source: string, buffer: AudioBuffer): Cue {
        let cue = this.buffers.get(source);
        if (cue) {
            this.buffers.delete(source);
        } else {
            const bytes = buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
            if (bytes > MAX_CUE_BYTES) throw new Error("Decoded sound exceeds 32 MiB.");
            for (const [key, candidate] of this.buffers) {
                if (this.buffers.size < MAX_CUES && this.cachedBytes + bytes <= MAX_CACHE_BYTES) break;
                if (candidate.users) continue;
                this.buffers.delete(key);
                this.cachedBytes -= candidate.bytes;
            }
            if (this.cachedBytes + bytes > MAX_CACHE_BYTES || this.buffers.size >= MAX_CUES) {
                throw new Error("Audio buffer budget reached. Active sounds are still playing.");
            }
            cue = { buffer, bytes, users: 0 };
            this.cachedBytes += bytes;
        }
        this.buffers.set(source, cue);
        cue.users++;
        return cue;
    }

    async play(sound: SoundRequest): Promise<boolean> {
        const context = this.context, epoch = this.epoch;
        if (this.voices.size + this.starting >= MAX_VOICES) {
            this.report(`Audio voice limit reached (${MAX_VOICES}).`);
            return false;
        }
        this.starting++;
        try {
            await this.unlocking;
            if (epoch !== this.epoch) return false;
            if (!context || context.state !== "running") { this.report("Click Run to enable audio playback."); return false; }
            const buffer = this.buffers.get(sound.source)?.buffer ?? await this.request(context, sound.source, epoch);
            if (epoch !== this.epoch) return false;
            const source = context.createBufferSource(), gain = context.createGain();
            const cue = this.acquire(sound.source, buffer);
            const release = () => {
                if (!this.voices.delete(source)) return;
                cue.users--;
                source.onended = null;
                source.disconnect();
                gain.disconnect();
            };
            this.voices.set(source, release);
            try {
                source.buffer = cue.buffer;
                gain.gain.value = sound.volume;
                source.connect(gain);
                gain.connect(context.destination);
                source.onended = release;
                source.start();
                return true;
            } catch (error) {
                release();
                throw error;
            }
        } catch (error) {
            if (epoch === this.epoch) this.report(`Audio playback failed: ${String(error)}`);
            return false;
        } finally {
            if (epoch === this.epoch) this.starting--;
        }
    }

    stop(): void {
        this.epoch++;
        this.starting = 0;
        this.pending.clear();
        for (const resume of this.waiting.splice(0)) resume();
        for (const [voice, release] of this.voices) {
            try { voice.stop(); }
            catch (error) { this.report(`Audio stop failed: ${String(error)}`); }
            finally { release(); }
        }
    }

    dispose(): void {
        this.stop();
        this.buffers.clear();
        this.cachedBytes = 0;
        void this.context?.close();
        this.context = null;
    }
}
