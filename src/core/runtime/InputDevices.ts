/** @module InputDevices @description Coordinate physical and on-screen controllers across Play, focus changes and the standalone hosts. */
import { InputActions } from "./InputActions";
import { GamepadBindings, InputGamepad, readGamepadBindings, writeGamepadBindings } from "./InputGamepad";
import { browserInputStorage, InputSettingsStorage } from "./InputSettings";
import { mountTouchControls } from "./InputTouch";

export type TouchMode = "auto" | "on" | "off";
export const TOUCH_MODE_KEY = "canvas-fogworks.touch-mode.v1";

function readTouchMode(storage: InputSettingsStorage | null): TouchMode {
    try {
        const value = storage?.getItem(TOUCH_MODE_KEY);
        if (value === "on" || value === "off") return value;
    } catch { /* Storage can be unavailable for local files. */ }
    return "auto";
}

/** One owner per host. Only active game frames may poll a gamepad or display touch controls. */
export class InputDevices {
    private gamepad: InputGamepad;
    private mode: TouchMode;
    private touch?: ReturnType<typeof mountTouchControls>;
    private layer: HTMLElement | null = null;
    private spatial = false;
    private changed = () => {};
    private active = false;
    private inspecting = false;
    private blurred = false;

    constructor(private actions: InputActions, private storage = browserInputStorage()) {
        this.mode = readTouchMode(storage);
        this.gamepad = new InputGamepad(actions, undefined, readGamepadBindings(storage));
    }

    get bindings() { return this.gamepad.bindings; }
    get touchMode() { return this.mode; }

    /** Keep controls usable for this session even if the browser declines local storage. */
    configureGamepad(next: GamepadBindings): boolean {
        this.gamepad.setBindings(next);
        this.reset();
        this.changed();
        if (!this.storage) return false;
        try { writeGamepadBindings(this.storage, next); return true; }
        catch { return false; }
    }

    configureTouch(next: TouchMode): boolean {
        this.mode = next;
        this.reset();
        this.syncOverlay();
        this.changed();
        if (!this.storage) return false;
        try { this.storage.setItem(TOUCH_MODE_KEY, next); return true; }
        catch { return false; }
    }

    attach(layer: HTMLElement | null, spatial: boolean, changed: () => void): () => void {
        this.layer = layer;
        this.spatial = spatial;
        this.changed = changed;
        const blur = () => { this.blurred = true; this.update(false); };
        const focus = () => { this.blurred = false; };
        const visibility = () => { if (document.hidden) this.update(false); };
        window.addEventListener("blur", blur);
        window.addEventListener("focus", focus);
        document.addEventListener("visibilitychange", visibility);
        return () => {
            window.removeEventListener("blur", blur);
            window.removeEventListener("focus", focus);
            document.removeEventListener("visibilitychange", visibility);
            this.update(false);
            this.layer = null;
            this.changed = () => {};
        };
    }

    /** A remap or controller test must not fire in-game actions. */
    inspectGamepad(inspecting: boolean): void {
        this.inspecting = inspecting;
        this.gamepad.reset();
        this.changed();
    }

    reset(): void {
        this.actions.clear();
        this.gamepad.reset();
        this.touch?.reset();
    }

    update(playing: boolean): void {
        const active = playing && !this.blurred && !document.hidden && document.body.dataset.inputCapturing !== "1";
        if (this.active !== active) {
            this.active = active;
            this.syncOverlay();
            if (!active) {
                this.reset();
                this.changed();
            }
        }
        if (active && !this.inspecting && this.gamepad.poll()) this.changed();
    }

    private syncOverlay(): void {
        const enabled = this.mode === "on" || (this.mode === "auto" && navigator.maxTouchPoints > 0);
        if (enabled && this.active && this.layer) {
            this.touch ??= mountTouchControls(this.layer, this.actions, { spatial: this.spatial, onChange: this.changed });
        } else {
            this.touch?.dispose();
            this.touch = undefined;
        }
    }
}
