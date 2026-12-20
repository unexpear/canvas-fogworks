/** @jest-environment jsdom */
/** @module InputDevices.test @description Device preference lifetime, input isolation while inspecting, and focus recovery in a mounted game. */
import { InputActions, PLAYER_ACTIONS } from "./InputActions";
import { InputDevices, TOUCH_MODE_KEY } from "./InputDevices";
import { GAMEPAD_STORAGE_KEY } from "./InputGamepad";
import { mountInputSettings } from "./InputSettingsView";

const host = document.createElement("div");
const toggle = document.createElement("button");
const layer = document.createElement("div");
const pick = (selector: string) => host.querySelector<HTMLElement>(selector)!.click();
const actions = new InputActions(PLAYER_ACTIONS);
let devices: InputDevices, remove: () => void;

beforeEach(() => {
    host.hidden = true;
    document.body.append(host, toggle, layer);
    actions.clear();
    devices = new InputDevices(actions);
    const detach = devices.attach(layer, false, () => {});
    const settings = mountInputSettings(host, { bindings: PLAYER_ACTIONS, devices, toggle, onChange: () => {} });
    remove = () => { settings.dispose(); detach(); };
});
afterEach(() => {
    remove();
    localStorage.clear();
    Reflect.deleteProperty(navigator, "getGamepads");
    Reflect.deleteProperty(navigator, "maxTouchPoints");
    document.body.replaceChildren();
});

test("automatic touch detection, manual overrides, keyboard capture and focus loss share one layer", () => {
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 3 });
    expect(layer.childElementCount).toBe(0);
    devices.update(true);
    expect(layer.querySelector('[data-touch-control="jump"]')).toBeTruthy();
    toggle.click();
    pick('[data-device="Touch"]');
    pick('input[value="off"]');
    expect(layer.childElementCount).toBe(0);
    expect(localStorage.getItem(TOUCH_MODE_KEY)).toBe("off");
    pick('input[value="on"]');
    expect(new InputDevices(actions).touchMode).toBe("on");
    pick('[data-device="Keyboard"]');
    pick('[aria-label="Add a key for Interact"]');
    devices.update(true);
    expect(layer.childElementCount).toBe(0);
    pick('[data-device="Touch"]');
    expect(document.body.dataset.inputCapturing).toBeUndefined();
    devices.update(true);
    expect(layer.querySelectorAll(".cf-touch")).toHaveLength(1);
    window.dispatchEvent(new Event("blur"));
    devices.update(true);
    expect(layer.childElementCount).toBe(0);
    window.dispatchEvent(new Event("focus"));
    devices.update(true);
    expect(layer.querySelectorAll(".cf-touch")).toHaveLength(1);
    devices.update(false);
    expect(layer.childElementCount).toBe(0);
});

test("remapping and checking a live gamepad never trigger its gameplay action", () => {
    const buttons = Array.from({length:16}, () => ({ pressed: false }));
    const sample = jest.fn(() => [{ connected: true, mapping: "standard", axes: [0,0], buttons }]);
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: sample });
    devices.update(true);
    toggle.click();
    pick('[data-device="Gamepad"]');
    const button = () => host.querySelector<HTMLSelectElement>('[aria-label="Gamepad button for Interact"]')!;
    button().value = "1";
    button().dispatchEvent(new Event("change"));
    expect(JSON.parse(localStorage.getItem(GAMEPAD_STORAGE_KEY)!).buttons.interact).toBe(1);
    expect(new InputDevices(actions).bindings.buttons.interact).toBe(1);
    buttons[1].pressed = true;
    devices.update(true);
    expect(actions.pressed("interact")).toBe(false);
    pick('[aria-label="Close controls"]');
    devices.update(true);
    expect(actions.held("interact")).toBe(false);
    buttons[1].pressed = false;
    devices.update(true);
    buttons[1].pressed = true;
    devices.update(true);
    expect(actions.pressed("interact")).toBe(true);
    toggle.click();
    expect(actions.held("interact")).toBe(false);
    pick('input[type="checkbox"]');
    expect(button().disabled).toBe(true);
    pick('[aria-label="Reset gamepad"]');
    expect(button().disabled).toBe(false);
    expect(button().value).toBe("2");
    toggle.click();
    devices.update(false);
    sample.mockClear();
    devices.update(false);
    expect(sample).not.toHaveBeenCalled();
});

test("invalid preferences fall back to auto and private storage still allows live changes", () => {
    const noStorage = { getItem: () => "broken", setItem() { throw Error("blocked"); } };
    const session = new InputDevices(actions, noStorage);
    expect(session.touchMode).toBe("auto");
    expect(session.configureTouch("on")).toBe(false);
    expect(session.touchMode).toBe("on");
    expect(session.configureGamepad({ ...session.bindings, enabled: false })).toBe(false);
    expect(session.bindings.enabled).toBe(false);
});

test("focused controls keep Space and Escape while forwarding key releases to Play", () => {
    const down = jest.fn(), up = jest.fn();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    try {
        toggle.click();
        const target = host.querySelector<HTMLButtonElement>('[data-device="Touch"]')!;
        target.focus();
        expect(target.dispatchEvent(new KeyboardEvent("keydown", { code:"Space", bubbles:true, cancelable:true }))).toBe(true);
        target.dispatchEvent(new KeyboardEvent("keyup", { code:"Space", bubbles:true }));
        expect(down).not.toHaveBeenCalled();
        expect(up).toHaveBeenCalledTimes(1);
        target.dispatchEvent(new KeyboardEvent("keydown", { key:"Escape", bubbles:true }));
        expect(host.hidden).toBe(true);
    } finally {
        window.removeEventListener("keydown", down);
        window.removeEventListener("keyup", up);
    }
});
