/**
 * @module UpdateTrial.test
 * @description Initial health checks, orderly closes, early renderer loss and late replies.
 */
import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { watchStartup } from "./UpdateTrial";

function observe(crashed = false) {
    const contents = Object.assign(new EventEmitter(), {
        isCrashed: () => crashed,
        executeJavaScript: jest.fn(async () => true)
    });
    let closed = false;
    const win = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => closed });
    const confirm = jest.fn();
    const rollback = jest.fn();
    watchStartup(win as unknown as BrowserWindow, confirm, rollback);
    return { confirm, rollback, contents, close: () => { closed = true; win.emit("closed"); } };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test("the first half minute must finish with a healthy renderer, then the observer is removed", async () => {
    const { confirm, rollback, contents, close } = observe();
    await jest.advanceTimersByTimeAsync(29999);
    expect(confirm).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(false);
    expect(contents.listenerCount("render-process-gone")).toBe(0);
    contents.emit("render-process-gone");
    close();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(rollback).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
});

test("a quick, clean quit is not a crash, even with a health probe in flight", async () => {
    const { confirm, rollback, contents, close } = observe();
    let finish!: (healthy: boolean) => void;
    contents.executeJavaScript.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await jest.advanceTimersByTimeAsync(2000);
    close();
    finish(false);
    await jest.advanceTimersByTimeAsync(40000);
    expect(rollback).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(true);
    expect(jest.getTimerCount()).toBe(0);
});

test.each(["already stopped", "renderer exited", "player error", "script rejected", "frozen"])(
    "automatically roll back exactly once when %s", async failure => {
        const { confirm, rollback, contents, close } = observe(failure === "already stopped");
        if (failure === "renderer exited") contents.emit("render-process-gone");
        if (failure === "player error") contents.executeJavaScript.mockResolvedValue(false);
        if (failure === "script rejected") contents.executeJavaScript.mockRejectedValue(new Error("closed"));
        if (failure === "frozen") contents.executeJavaScript.mockImplementation(() => new Promise(() => {}));
        await jest.advanceTimersByTimeAsync(30000);
        contents.emit("render-process-gone");
        close();
        expect(rollback).toHaveBeenCalledTimes(1);
        expect(confirm).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(0);
    }
);
