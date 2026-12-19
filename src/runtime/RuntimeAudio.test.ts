/** @module RuntimeAudio.test @description Shared audio memory, decode scheduling and stop/restart behavior. */
import { RuntimeAudio } from "./RuntimeAudio";

const cue = (id: number) => ({ source: "data:audio/wav;base64," + btoa(String(id)), volume: 0.45 });
const decoded = (mib: number) => ({ numberOfChannels: 2, length: mib * 1024 * 1024 / 8 } as AudioBuffer);
const original = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");

function fixture() {
    const report = jest.fn();
    const makeVoice = () => ({
        connect: jest.fn(), disconnect: jest.fn(), start: jest.fn(), stop: jest.fn(),
        onended: null as null | (() => void)
    });
    const context = {
        resume: jest.fn(async () => {}), close: jest.fn(async () => {}), state: "running",
        decodeAudioData: jest.fn(async (_: ArrayBuffer) => decoded(1)),
        createBufferSource: jest.fn(makeVoice),
        createGain: jest.fn(() => ({ gain: { value: 0 }, connect: jest.fn(), disconnect: jest.fn() }))
    };
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: jest.fn(() => context) });
    const audio = new RuntimeAudio(report);
    const play = (id: number) => audio.play(cue(id));
    const end = (index: number) => context.createBufferSource.mock.results[index].value.onended();
    return { audio, context, play, end, report, makeVoice };
}

afterEach(() => {
    if (original) Object.defineProperty(globalThis, "AudioContext", original);
    else Reflect.deleteProperty(globalThis, "AudioContext");
});

test("concurrent plays share one decode but have independent gains and cleanup", async () => {
    const { audio, context, play, end } = fixture();
    await audio.unlock();
    expect(await Promise.all([play(1), audio.play({ ...cue(1), volume: 0.9 })])).toEqual([true, true]);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(context.createGain.mock.results.map(result => result.value.gain.value)).toEqual([0.45, 0.9]);
    end(0);
    audio.stop();
    expect(context.createBufferSource.mock.results[0].value.stop).not.toHaveBeenCalled();
    expect(context.createBufferSource.mock.results[1].value.stop).toHaveBeenCalledTimes(1);
    for (const result of [...context.createBufferSource.mock.results, ...context.createGain.mock.results]) {
        expect(result.value.disconnect).toHaveBeenCalledTimes(1);
    }
    expect(await play(1)).toBe(true);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(1);
    audio.dispose();
    expect(context.close).toHaveBeenCalledTimes(1);
});

test("the decoded budget includes channels, honors the exact boundary and keeps recently used cues", async () => {
    const { audio, context, play, end } = fixture();
    await audio.unlock();
    context.decodeAudioData.mockResolvedValue(decoded(32));
    for (const [index, id] of [1, 2, 1, 3, 1, 2].entries()) {
        expect(await play(id)).toBe(true);
        end(index);
    }
    expect(context.decodeAudioData).toHaveBeenCalledTimes(4);
});

test("active voices stay pinned under pressure and release their space when ended", async () => {
    const { audio, context, play, end, report } = fixture();
    await audio.unlock();
    context.decodeAudioData.mockResolvedValue(decoded(32));
    expect(await play(1)).toBe(true);
    expect(await play(2)).toBe(true);
    expect(await play(3)).toBe(false);
    expect(report).toHaveBeenCalledWith(expect.stringContaining("budget"));
    end(1);
    expect(await play(3)).toBe(true);
    expect(await play(1)).toBe(true);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(4);
    expect(context.createBufferSource.mock.results[0].value.stop).not.toHaveBeenCalled();
});

test("small sounds also obey the 32 cue limit", async () => {
    const { audio, context, play, end } = fixture();
    await audio.unlock();
    for (let id = 0; id < 33; id++) {
        expect(await play(id)).toBe(true);
        end(id);
    }
    expect(await play(0)).toBe(true);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(34);
});

test("failed or oversized decodes can be retried and a failed start releases its voice", async () => {
    const { audio, context, play, makeVoice, report } = fixture();
    await audio.unlock();
    context.decodeAudioData.mockRejectedValueOnce(new Error("decoder busy")).mockResolvedValueOnce(decoded(33));
    expect(await play(4)).toBe(false);
    expect(await play(4)).toBe(false);
    expect(report).toHaveBeenLastCalledWith(expect.stringContaining("32 MiB"));
    const broken = makeVoice();
    broken.start.mockImplementation(() => { throw new Error("device changed"); });
    context.createBufferSource.mockReturnValueOnce(broken);
    expect(await play(4)).toBe(false);
    expect(broken.disconnect).toHaveBeenCalledTimes(1);
    expect(await play(4)).toBe(true);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(3);
    expect(report).toHaveBeenCalledTimes(3);
});

test("a burst starts four decodes at a time and reserves at most 32 voices while waiting", async () => {
    const { audio, context, play, report } = fixture();
    await audio.unlock();
    let resolve!: (value: AudioBuffer) => void;
    context.decodeAudioData.mockReturnValue(new Promise<AudioBuffer>(done => { resolve = done; }));
    const burst = Array.from({ length: 33 }, (_, index) => play(index));
    await Promise.resolve();
    expect(context.decodeAudioData).toHaveBeenCalledTimes(4);
    expect(await burst[32]).toBe(false);
    resolve(decoded(1));
    expect((await Promise.all(burst)).filter(Boolean)).toHaveLength(32);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(32);
    expect(report).toHaveBeenCalledTimes(1);
});

test("Stop drops queued work and ignores an old decode failure even after replay of the same sound", async () => {
    const { audio, context, play, report } = fixture();
    await audio.unlock();
    let reject!: (error: Error) => void;
    const delayed = new Promise<AudioBuffer>((_, fail) => { reject = fail; });
    for (let i = 0; i < 4; i++) context.decodeAudioData.mockReturnValueOnce(delayed);
    const burst = Array.from({ length: 8 }, (_, index) => play(index));
    await Promise.resolve();
    audio.stop();
    const replay = play(0);
    reject(new Error("stale failure"));
    expect(await Promise.all(burst)).toEqual(Array(8).fill(false));
    expect(await replay).toBe(true);
    expect(report).not.toHaveBeenCalled();
    expect(context.decodeAudioData).toHaveBeenCalledTimes(5);
    expect(context.createBufferSource).toHaveBeenCalledTimes(1);
});

test("a late decode cannot start or repopulate a disposed player's cache", async () => {
    const { audio, context, play } = fixture();
    await audio.unlock();
    let resolve!: (value: AudioBuffer) => void;
    context.decodeAudioData.mockReturnValueOnce(new Promise<AudioBuffer>(done => { resolve = done; }));
    const pending = play(1);
    await Promise.resolve();
    audio.dispose();
    resolve(decoded(1));
    expect(await pending).toBe(false);
    expect(context.createBufferSource).not.toHaveBeenCalled();
    await audio.unlock();
    expect(await play(1)).toBe(true);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(2);
});
