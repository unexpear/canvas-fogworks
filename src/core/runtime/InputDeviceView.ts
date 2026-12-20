/** @module InputDeviceView @description Shared gamepad remapping, live controller check and touch preferences in Controls. */
import { InputDevices, TouchMode } from "./InputDevices";
import { defaultGamepadBindings, GAMEPAD_BUTTON_LABELS } from "./InputGamepad";
import { NAMED_INPUTS } from "./InputSettings";

function note(text: string): HTMLParagraphElement {
    const p = document.createElement("p");
    p.textContent = text;
    return p;
}

function persistence(field: HTMLElement) {
    const feedback = note("");
    feedback.setAttribute("role", "status");
    field.append(feedback);
    return (saved: boolean) => {
        feedback.textContent = saved ? "Controls updated." : "Storage unavailable. Changes apply to this session only.";
    };
}

export function renderTouch(field: HTMLElement, devices: InputDevices): void {
    field.append(note("Use the on-screen stick and action buttons together during Play."));
    const report = persistence(field);
    const modes: [TouchMode, string, string][] = [
        ["auto", "Automatic", "Show controls on touchscreens."],
        ["on", "Always show", "Try the controls with a mouse, pen or touch."],
        ["off", "Hide", "Leave the entire viewport clear."]
    ];
    for (const [value, name, detail] of modes) {
        const label = document.createElement("label");
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "touch-mode";
        radio.value = value;
        radio.checked = devices.touchMode === value;
        radio.addEventListener("change", () => { if (radio.checked) report(devices.configureTouch(value)); });
        const description = document.createElement("span");
        const title = document.createElement("strong");
        title.textContent = name;
        description.append(title, document.createElement("br"), detail);
        label.append(radio, description);
        field.append(label);
    }
    field.append(note("In 2D, push up or tap Jump. In 3D, use Up and Down for height. Hold Run to move faster."));
}

/** Show standard buttons and stick directions without consuming gameplay edges. */
function controllerStatus(): string {
    if (!navigator.getGamepads) return "Gamepad input is unavailable in this browser.";
    try {
        const pads = Array.from(navigator.getGamepads()).filter((pad): pad is Gamepad => !!pad?.connected);
        if (!pads.length) return "Press a button on your controller to connect.";
        const standard = pads.filter(pad => pad.mapping === "standard");
        if (!standard.length) return "Controller detected. A standard gamepad mapping is required.";
        const activity: string[] = [];
        standard.forEach((pad, index) => {
            const held = GAMEPAD_BUTTON_LABELS.filter((_, i) => pad.buttons[i]?.pressed);
            const [x, y] = pad.axes;
            if (Math.abs(x) >= 0.5) held.push(x < 0 ? "Left" : "Right");
            if (Math.abs(y) >= 0.5) held.push(y < 0 ? "Forward" : "Back");
            if (held.length) activity.push((standard.length > 1 ? "Pad " + (index + 1) + " · " : "") + held.join(" · "));
        });
        return activity.join(" / ") || "Connected · Move the left stick or press a button.";
    } catch { return "This browser blocked gamepad access."; }
}

export function renderGamepad(field: HTMLElement, devices: InputDevices): () => void {
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = devices.bindings.enabled;
    const toggle = document.createElement("label");
    toggle.append(enabled, "Enable standard gamepads");
    const live = note("");
    live.className = "cf-pad-monitor";
    field.append(toggle, live, note("The left stick controls movement. Choose an extra button for each direction or action."));
    const report = persistence(field);
    const selects = new Map<string, HTMLSelectElement>();
    const shared = note("");
    function refresh() {
        const { enabled: active, buttons } = devices.bindings;
        enabled.checked = active;
        const owners = new Map<number, string[]>();
        for (const { name, label } of NAMED_INPUTS) {
            const select = selects.get(name)!;
            select.value = String(buttons[name]);
            select.disabled = !active;
            if (buttons[name] !== -1) owners.set(buttons[name], [...(owners.get(buttons[name]) ?? []), label]);
        }
        shared.textContent = [...owners].filter(([, names]) => names.length > 1)
            .map(([id, names]) => GAMEPAD_BUTTON_LABELS[id] + " controls " + names.join(" and ") + ".").join(" ");
    }
    enabled.addEventListener("change", () => {
        report(devices.configureGamepad({ ...devices.bindings, enabled: enabled.checked }));
        refresh();
    });
    for (const { name, label } of NAMED_INPUTS) {
        const row = document.createElement("label");
        const select = document.createElement("select");
        select.setAttribute("aria-label", "Gamepad button for " + label);
        select.add(new Option("Unbound", "-1"));
        GAMEPAD_BUTTON_LABELS.forEach((text, index) => select.add(new Option(text, String(index))));
        select.addEventListener("change", () => {
            const buttons = { ...devices.bindings.buttons, [name]: Number(select.value) };
            report(devices.configureGamepad({ ...devices.bindings, buttons }));
            refresh();
        });
        selects.set(name, select);
        row.append(label, select);
        field.append(row);
    }
    const reset = document.createElement("button");
    reset.type = "button";
    reset.textContent = "Reset gamepad";
    reset.setAttribute("aria-label", "Reset gamepad");
    reset.addEventListener("click", () => { report(devices.configureGamepad(defaultGamepadBindings())); refresh(); });
    field.append(shared, reset);
    refresh();
    const inspect = () => {
        const message = enabled.checked ? controllerStatus() : "Gamepad input is off.";
        if (live.textContent !== message) live.textContent = message;
    };
    devices.inspectGamepad(true);
    inspect();
    const timer = window.setInterval(inspect, 150);
    return () => { window.clearInterval(timer); devices.inspectGamepad(false); };
}
