/** @module InputGamepad.test @description Mixed input edges, standard controllers and gamepad preferences. */
import { InputActions, PLAYER_ACTIONS } from "./InputActions";
import { GAMEPAD_BUTTON_LABELS, GAMEPAD_STORAGE_KEY, InputGamepad, defaultGamepadBindings, gamepadBindingsError,
    readGamepadBindings, writeGamepadBindings } from "./InputGamepad";
import { INPUT_SETTINGS_STORAGE_KEY, platformerInput, spatialInput } from "./InputSettings";

function controller() {
    return { connected: true, mapping: "standard" as GamepadMappingType, axes: [0, 0],
        buttons: Array.from({ length: 16 }, () => ({ pressed: false })) };
}

test("keyboard aliases and other sources share one press and one final release", () => {
    const input = new InputActions(PLAYER_ACTIONS);
    input.setKey("KeyF", true);
    expect(input.pressed("interact")).toBe(true);
    const names = ["interact", "interact", "left"];
    input.setSource("pad", names);
    names.length = 0;
    input.setSource("touch", ["interact"]);
    input.setKey("KeyF", false);
    input.setSource("pad", ["right", "interact"]);
    expect(input.axis("left", "right")).toBe(1);
    expect(input.released("left")).toBe(true);
    input.setSource("touch", []);
    expect(input.pressed("interact")).toBe(false);
    expect(input.held("interact")).toBe(true);
    expect(input.released("interact")).toBe(false);
    input.setSource("pad", []);
    expect(input.released("interact")).toBe(true);
    expect(input.released("interact")).toBe(false);
});

test("clear and rebind discard sources and stale edges, including a key shared by two actions", () => {
    const input = new InputActions(PLAYER_ACTIONS);
    input.setKey("ArrowUp", true);
    input.setSource("pad", ["jump", "unknown"]);
    expect(input.held("unknown")).toBe(false);
    input.setKey("ArrowUp", false);
    expect(input.held("jump")).toBe(true);
    expect(input.held("forward")).toBe(false);
    input.clear();
    expect(input.pressed("jump")).toBe(false);
    expect(input.released("forward")).toBe(false);
    expect(input.held("jump")).toBe(false);
    input.setSource("pad", ["jump"]);
    expect(() => input.rebind({ "bad key": [] })).toThrow();
    expect(input.held("jump")).toBe(true);
    input.rebind({ jump: ["KeyJ"] });
    expect(input.held("jump")).toBe(false);
    expect(input.pressed("jump")).toBe(false);
    input.setSource("pad", []);
    input.setKey("KeyJ", true);
    expect(input.pressed("jump")).toBe(true);
});

test("standard controller defaults drive both players, with no repeated interaction on a held button", () => {
    const input = new InputActions(PLAYER_ACTIONS), pad = controller();
    const gamepad = new InputGamepad(input, () => [pad]);
    for (const index of [0, 2, 5, 7, 13, 14]) pad.buttons[index].pressed = true;
    expect(gamepad.poll()).toBe(true);
    expect(platformerInput(input)).toEqual({ left: true, right: false, jump: true, run: true, down: true });
    expect(spatialInput(input)).toEqual({ x: -1, y: 1, z: 1, speed: 7 });
    expect(input.pressed("interact")).toBe(true);
    expect(gamepad.poll()).toBe(false);
    expect(input.pressed("interact")).toBe(false);
    pad.buttons.forEach(button => { button.pressed = false; });
    for (const index of [4, 12, 15]) pad.buttons[index].pressed = true;
    expect(gamepad.poll()).toBe(true);
    expect(input.released("interact")).toBe(true);
    expect(spatialInput(input)).toEqual({ x: 1, y: -1, z: -1, speed: 4 });
});

test("hysteresis rejects drift on either axis and does not transfer between pads or directions", () => {
    const input = new InputActions(PLAYER_ACTIONS), one = controller(), two = controller();
    const gamepad = new InputGamepad(input, () => [one, null, two]);
    one.axes = [0.49, -0.49];
    expect(gamepad.poll()).toBe(false);
    one.axes = [0.5, -1];
    expect(gamepad.poll()).toBe(true);
    expect(spatialInput(input)).toMatchObject({ x: 1, z: -1 });
    one.axes = [0.4, -0.4];
    expect(gamepad.poll()).toBe(false);
    two.axes = [0.4, -0.4];
    one.axes = [-0.4, -0.34];
    expect(gamepad.poll()).toBe(true);
    expect(spatialInput(input)).toMatchObject({ x: 0, z: 0 });
    one.axes = [-1, 1]; gamepad.poll();
    expect(spatialInput(input)).toMatchObject({ x: -1, z: 1 });
    one.axes = [NaN, Infinity]; gamepad.poll();
    expect(spatialInput(input)).toMatchObject({ x: 0, z: 0 });
});

test("handoff and disconnect across devices preserve other input, ignoring unmapped and empty slots", () => {
    const input = new InputActions(PLAYER_ACTIONS), one = controller(), two = controller(), other = controller();
    const pads = [one, two, other];
    other.mapping = ""; other.buttons[0].pressed = true;
    const gamepad = new InputGamepad(input, () => pads);
    input.setKey("Space", true);
    one.buttons[2].pressed = true;
    gamepad.poll();
    expect(input.pressed("interact")).toBe(true);
    one.connected = false; two.buttons[2].pressed = true;
    expect(gamepad.poll()).toBe(false);
    expect(input.pressed("interact")).toBe(false);
    expect(input.released("interact")).toBe(false);
    pads.splice(1, 1);
    expect(gamepad.poll()).toBe(true);
    expect(input.released("interact")).toBe(true);
    expect(input.held("jump")).toBe(true);
    input.setKey("Space", false);
    expect(input.held("jump")).toBe(false);
});

test("lost permission and reset require a neutral sample before movement or interaction returns", () => {
    const input = new InputActions(PLAYER_ACTIONS), pad = controller();
    let blocked = false;
    const gamepad = new InputGamepad(input, () => { if (blocked) throw new Error("Denied"); return [pad]; });
    input.setKey("KeyD", true);
    for (const loseInput of ["permission", "reset"]) {
        pad.buttons[2].pressed = true; pad.axes[1] = 0.8;
        gamepad.poll();
        expect(input.pressed("interact")).toBe(true);
        if (loseInput === "reset") gamepad.reset();
        else { blocked = true; expect(gamepad.poll()).toBe(true); blocked = false; }
        expect(input.held("interact")).toBe(false);
        expect(input.held("right")).toBe(true);
        expect(gamepad.poll()).toBe(false);
        pad.buttons[2].pressed = false;
        gamepad.poll();
        expect(input.held("back")).toBe(false);
        pad.axes[1] = 0;
        gamepad.poll();
    }
});

test("button rebind is isolated, can share and unbind buttons, and disabling stops polling", () => {
    const input = new InputActions(PLAYER_ACTIONS), pad = controller();
    const read = jest.fn(() => [pad]);
    const gamepad = new InputGamepad(input, read);
    pad.buttons[2].pressed = true;
    gamepad.poll();
    expect(input.pressed("interact")).toBe(true);
    const buttons = { ...gamepad.bindings.buttons, jump: 1, interact: 1, left: -1 };
    gamepad.setBindings({ enabled: true, buttons });
    buttons.jump = 0;
    expect(input.held("interact")).toBe(false);
    expect(gamepad.poll()).toBe(false);
    pad.buttons[1].pressed = pad.buttons[14].pressed = true;
    expect(gamepad.poll()).toBe(true);
    expect(input.pressed("jump")).toBe(true);
    expect(input.pressed("interact")).toBe(true);
    expect(input.held("left")).toBe(false);
    pad.axes[0] = -1;
    gamepad.poll();
    expect(input.held("left")).toBe(true);
    expect(() => gamepad.setBindings({ enabled: true, buttons: {} })).toThrow();
    expect(input.held("left")).toBe(true);
    gamepad.setBindings({ ...gamepad.bindings, enabled: false });
    expect(input.held("left")).toBe(false);
    read.mockClear();
    expect(gamepad.poll()).toBe(false);
    expect(read).not.toHaveBeenCalled();
});

test("button settings round-trip independently and reject partial, invalid, inaccessible and future records", () => {
    const values = new Map<string, string>([[INPUT_SETTINGS_STORAGE_KEY, "keyboard"]]);
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) };
    const defaults = defaultGamepadBindings(), saved = { enabled: false, buttons: { ...defaults.buttons, interact: 3, run: -1 } };
    writeGamepadBindings(storage, saved);
    expect(values.get(INPUT_SETTINGS_STORAGE_KEY)).toBe("keyboard");
    expect(readGamepadBindings(storage)).toEqual(saved);
    for (const index of [NaN, Infinity, -2, 1.5, GAMEPAD_BUTTON_LABELS.length]) {
        const invalid = { enabled: false, buttons: { ...saved.buttons, run: index } };
        expect(gamepadBindingsError(invalid)).toContain("Run");
        expect(() => writeGamepadBindings(storage, invalid)).toThrow();
        expect(readGamepadBindings(storage)).toEqual(saved);
    }
    for (const record of ["oops", "null", " ".repeat(4096), JSON.stringify({ ...saved, version: 2 }),
        JSON.stringify({ ...saved, version: 1, enabled: 0 }), JSON.stringify({ ...saved, version: 1, buttons: { jump: 1 } })]) {
        values.set(GAMEPAD_STORAGE_KEY, record);
        expect(readGamepadBindings(storage)).toEqual(defaults);
    }
    expect(readGamepadBindings(null)).toEqual(defaults);
    expect(readGamepadBindings({ ...storage, getItem() { throw new Error("Denied"); } })).toEqual(defaults);
});
