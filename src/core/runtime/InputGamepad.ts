/** @module InputGamepad @description Standard gamepad polling, named action mapping and local button preferences. */
import { InputActions } from "./InputActions";
import { browserInputStorage, InputSettingsStorage, NAMED_INPUTS } from "./InputSettings";

export interface GamepadBindings {
    readonly enabled: boolean;
    /** Standard button index for each action, or -1 to leave that button unbound. */
    readonly buttons: Readonly<Record<string, number>>;
}

export const GAMEPAD_STORAGE_KEY = "canvas-fogworks.gamepad.v1";
export const GAMEPAD_BUTTON_LABELS: readonly string[] = [
    "South (A)", "East (B)", "West (X)", "North (Y)", "Left bumper", "Right bumper",
    "Left trigger", "Right trigger", "Back", "Start", "Left stick click", "Right stick click",
    "D-pad up", "D-pad down", "D-pad left", "D-pad right"
];

export function defaultGamepadBindings(): GamepadBindings {
    return { enabled: true, buttons: {
        left: 14, right: 15, forward: 12, back: 13, up: 5, down: 4, jump: 0, run: 7, interact: 2
    } };
}

export function gamepadBindingsError(bindings: GamepadBindings): string | null {
    if (!bindings || typeof bindings.enabled !== "boolean" || !bindings.buttons
        || typeof bindings.buttons !== "object" || Array.isArray(bindings.buttons)
        || Object.keys(bindings.buttons).length !== NAMED_INPUTS.length) return "Expected a gamepad setting for every action.";
    for (const { name, label } of NAMED_INPUTS) {
        const index = bindings.buttons[name];
        if (!Object.prototype.hasOwnProperty.call(bindings.buttons, name)
            || !Number.isInteger(index) || index < -1 || index >= GAMEPAD_BUTTON_LABELS.length) {
            return `Invalid gamepad button for ${label}.`;
        }
    }
    return null;
}

export function readGamepadBindings(storage: InputSettingsStorage | null): GamepadBindings {
    try {
        const raw = storage?.getItem(GAMEPAD_STORAGE_KEY);
        if (raw && raw.length <= 2048) {
            const saved = JSON.parse(raw);
            if (saved?.version === 1 && !gamepadBindingsError(saved)) return { enabled: saved.enabled, buttons: saved.buttons };
        }
    } catch { /* Storage may be blocked or contain broken JSON. Use a fresh default. */ }
    return defaultGamepadBindings();
}

export function writeGamepadBindings(storage: InputSettingsStorage, bindings: GamepadBindings): void {
    const error = gamepadBindingsError(bindings);
    if (error) throw new Error(error);
    storage.setItem(GAMEPAD_STORAGE_KEY, JSON.stringify({ version: 1, enabled: bindings.enabled, buttons: bindings.buttons }));
}

function copyBindings(bindings: GamepadBindings): GamepadBindings {
    const error = gamepadBindingsError(bindings);
    if (error) throw new Error(error);
    return Object.freeze({ enabled: bindings.enabled, buttons: Object.freeze({ ...bindings.buttons }) });
}

type Controller = Pick<Gamepad, "connected" | "mapping" | "axes"> & { readonly buttons: readonly Pick<GamepadButton, "pressed">[] };
type GamepadReader = () => readonly (Controller | null)[];
const NO_PADS: readonly Controller[] = [];
function readPads() {
    return typeof navigator === "undefined" ? NO_PADS : navigator.getGamepads?.() ?? NO_PADS;
}

// One bit for each of the nine named actions. Keep hysteresis separate for every controller.
const bit = (name: typeof NAMED_INPUTS[number]["name"]) => 1 << NAMED_INPUTS.findIndex(item => item.name === name);
const LEFT = bit("left"), RIGHT = bit("right"), FORWARD = bit("forward"), BACK = bit("back");
function stick(value: number, previous: number, negative: number, positive: number): number {
    if (!Number.isFinite(value)) return 0;
    const direction = value < 0 ? negative : positive;
    return Math.abs(value) >= (previous & direction ? 0.35 : 0.5) ? direction : 0;
}

export class InputGamepad {
    private mapping: GamepadBindings;
    private readonly sticks: number[] = [];
    private held = 0;
    private awaitingNeutral = false;

    constructor(private readonly actions: InputActions, private readonly read: GamepadReader = readPads,
        initial: GamepadBindings = readGamepadBindings(browserInputStorage())) {
        this.mapping = copyBindings(initial);
    }

    get bindings(): GamepadBindings { return this.mapping; }

    setBindings(bindings: GamepadBindings): void {
        this.mapping = copyBindings(bindings);
        this.reset();
    }

    /** Ignore a button or stick held across focus loss, a pause or a settings change. */
    reset(): void {
        this.awaitingNeutral = true;
        this.sticks.length = 0;
        this.publish(0);
    }

    /** Poll from active frames. A blocked API releases only gamepad input. */
    poll(): boolean {
        if (!this.bindings.enabled) return false;
        let held: number;
        try { held = this.sample(this.read()); }
        catch {
            const changed = this.held !== 0;
            this.reset();
            return changed;
        }
        if (this.awaitingNeutral && held !== 0) return false;
        this.awaitingNeutral = false;
        return this.publish(held);
    }

    private sample(pads: ReturnType<GamepadReader>): number {
        let held = 0;
        this.sticks.length = pads.length;
        for (let i = 0; i < pads.length; i++) {
            const pad = pads[i];
            if (!pad?.connected || pad.mapping !== "standard") { this.sticks[i] = 0; continue; }
            const previous = this.sticks[i] ?? 0;
            this.sticks[i] = stick(pad.axes[0], previous, LEFT, RIGHT) | stick(pad.axes[1], previous, FORWARD, BACK);
            held |= this.sticks[i];
            for (let j = 0; j < NAMED_INPUTS.length; j++) {
                const button = this.bindings.buttons[NAMED_INPUTS[j].name];
                if (button >= 0 && pad.buttons[button]?.pressed) held |= 1 << j;
            }
        }
        return held;
    }

    private publish(held: number): boolean {
        if (held === this.held) return false;
        this.held = held;
        const names: string[] = [];
        for (let i = 0; i < NAMED_INPUTS.length; i++) if (held & (1 << i)) names.push(NAMED_INPUTS[i].name);
        this.actions.setSource("gamepad", names);
        return true;
    }
}
