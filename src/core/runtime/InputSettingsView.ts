/** @module InputSettingsView @description Shared keyboard, gamepad and touch preferences for Play and exported games. */
import { InputDevices } from "./InputDevices";
import { renderGamepad, renderTouch } from "./InputDeviceView";
import { ActionBindings } from "./InputActions";
import { onInputFocusLoss } from "./InputKeyboard";
import { NAMED_INPUTS, addInputCode, defaultInputBindings, eventCode, inputCodeLabel, inputLabel, removeInputCode, sharedInputWarnings } from "./InputSettings";

export interface InputSettingsController { dispose(): void }

/** `onChange` may throw; the previous bindings stay on screen and the error is shown. */
export function mountInputSettings(container: HTMLElement, options: {
    bindings: ActionBindings;
    devices?: InputDevices;
    onClose?: () => void;
    onChange: (bindings: ActionBindings) => void;
    onCaptureStart?: () => void;
    /** Standalone players hide the panel instead of unmounting it. */
    toggle?: HTMLElement;
}): InputSettingsController {
    let bindings = options.bindings, capturing: string | null = null, error = "";
    let tab = "Keyboard";
    let disposeMonitor: (() => void) | undefined;
    const stopMonitor = () => {
        disposeMonitor?.();
        disposeMonitor = undefined;
    };
    const onKey = (event: KeyboardEvent) => {
        if (!capturing) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        if (event.key === "Escape" || event.code === "Escape") { cancelCapture(); return; }
        if (event.ctrlKey || event.altKey || event.metaKey) { error = "Bind one key, without Ctrl, Alt or Command."; render(); return; }
        const code = eventCode(event);
        if (!code) { error = "That key cannot be bound."; render(); return; }
        const action = capturing;
        const edited = addInputCode(bindings, action, code);
        if (edited.error) { error = edited.error; render(); return; }
        commit(edited.bindings);
    };
    const cancelCapture = () => { if (!capturing) return; capturing = null; error = ""; render(); };
    const togglePanel = () => {
        container.hidden = !container.hidden;
        options.toggle?.setAttribute("aria-expanded", String(!container.hidden));
        if (container.hidden) { cancelCapture(); stopMonitor(); }
        else render();
    };
    options.toggle?.addEventListener("click", togglePanel);
    window.addEventListener("keydown", onKey, true);
    const removeFocusListener = onInputFocusLoss(cancelCapture);
    render();
    return { dispose() {
        stopMonitor();
        options.toggle?.removeEventListener("click", togglePanel);
        window.removeEventListener("keydown", onKey, true);
        removeFocusListener();
        delete document.body.dataset.inputCapturing;
        container.replaceChildren();
    } };

    function commit(next: ActionBindings) {
        try { options.onChange(next); bindings = next; error = ""; capturing = null; }
        catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
        render();
    }
    function render() {
        stopMonitor();
        if (capturing) document.body.dataset.inputCapturing = "1";
        else delete document.body.dataset.inputCapturing;
        const field = document.createElement("fieldset");
        field.setAttribute("aria-label", "Input settings");
        field.className = "cf-controls";
        // Space must activate a focused control. Key-up still reaches Play to release held input.
        field.addEventListener("keydown", event => {
            event.stopPropagation();
            if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
            if (options.onClose) options.onClose();
            else if (options.toggle && !container.hidden) togglePanel();
        });
        const style = document.createElement("style");
        style.textContent = controlsStyle;
        const bar = document.createElement("div");
        bar.className = "cf-control-tabs";
        if (options.devices) for (const name of ["Keyboard", "Gamepad", "Touch"]) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = name;
            button.dataset.device = name;
            button.setAttribute("aria-pressed", String(name === tab));
            button.addEventListener("click", () => {
                tab = name;
                capturing = null;
                error = "";
                render();
                container.querySelector<HTMLButtonElement>('[data-device][aria-pressed="true"]')?.focus();
            });
            bar.append(button);
        }
        if (options.toggle || options.onClose) {
            const close = document.createElement("button");
            close.type = "button";
            close.textContent = "×";
            close.setAttribute("aria-label", "Close controls");
            close.addEventListener("click", options.onClose ?? togglePanel);
            bar.append(close);
        }
        field.append(bar);
        container.replaceChildren(style, field);
        if (options.devices && tab === "Gamepad") {
            if (!container.hidden) disposeMonitor = renderGamepad(field, options.devices);
            return;
        }
        if (options.devices && tab === "Touch") { renderTouch(field, options.devices); return; }
        renderKeyboard(field);
    }
    function renderKeyboard(field: HTMLElement) {
        const note = document.createElement("p");
        note.setAttribute("role", "status");
        note.textContent = capturing ? `Press a key for ${inputLabel(capturing)}. Escape cancels.` : "Select a key to remove it. Add up to four keys per action.";
        field.append(note);
        for (const item of NAMED_INPUTS) {
            const row = document.createElement("div");
            const title = document.createElement("span");
            title.textContent = item.label;
            row.append(title);
            for (const code of bindings[item.name] ?? []) {
                if ((bindings[item.name] ?? []).length < 2) continue;
                const remove = document.createElement("button");
                remove.type = "button";
                remove.textContent = inputCodeLabel(code);
                remove.setAttribute("aria-label", `Remove ${inputCodeLabel(code)} from ${item.label}`);
                remove.addEventListener("click", () => {
                    const edited = removeInputCode(bindings, item.name, code);
                    if (edited.error) { error = edited.error; render(); return; }
                    commit(edited.bindings);
                });
                row.append(remove);
            }
            if ((bindings[item.name] ?? []).length < 2) {
                const only = document.createElement("span");
                only.textContent = (bindings[item.name] ?? []).map(inputCodeLabel).join(", ");
                row.append(only);
            }
            const add = document.createElement("button");
            add.type = "button";
            add.textContent = capturing === item.name ? "Press a key" : "Add key";
            add.setAttribute("aria-pressed", capturing === item.name ? "true" : "false");
            add.setAttribute("aria-label", `Add a key for ${item.label}`);
            add.addEventListener("click", () => {
                capturing = capturing === item.name ? null : item.name;
                if (capturing) options.onCaptureStart?.();
                error = "";
                render();
            });
            row.append(add);
            field.append(row);
        }
        const shared = document.createElement("p");
        shared.setAttribute("role", "status");
        shared.textContent = sharedInputWarnings(bindings).join(" ");
        field.append(shared);
        const reset = document.createElement("button");
        reset.type = "button";
        reset.textContent = "Reset to defaults";
        reset.setAttribute("aria-label", "Reset controls to defaults");
        reset.addEventListener("click", () => commit(defaultInputBindings()));
        field.append(reset);
        const alert = document.createElement("p");
        alert.setAttribute("role", "alert");
        alert.hidden = error === "";
        alert.textContent = error;
        field.append(alert);
    }
}

const controlsStyle = `
.cf-controls{font:13px/1.4 system-ui,sans-serif;color:#edf2ff;background:#181f2e;
    margin:0;box-sizing:border-box;width:min(386px,calc(100vw - 28px));padding:0 14px 14px;
    min-width:0;color-scheme:dark;border:1px solid #434e65;border-radius:12px;box-shadow:0 12px 36px #070a1240;white-space:normal}
.cf-controls p{padding:0;margin:10px 0;color:#bbcae2;font:inherit}
.cf-controls p:empty{display:none}
.cf-controls [role=alert]{color:#ffbfa6}
.cf-controls div,.cf-controls label{display:flex;align-items:center;gap:6px;flex-wrap:wrap;
    padding:5px 0;border-bottom:1px solid #2b364b;min-height:30px}
.cf-controls label:has(input){cursor:pointer;gap:12px;padding:10px 0}
.cf-controls label span{flex:1}
.cf-controls div>span:first-child{margin-right:auto}
.cf-controls label:has(input:checked) strong{color:#84e6d6}
.cf-controls input{width:17px;height:17px;accent-color:#69dec9;cursor:pointer}
.cf-controls button,.cf-controls select{margin:0;padding:5px 8px;border:1px solid #495978;
    border-radius:6px;background:#273349;color:#ecf3ff;font:inherit;cursor:pointer}
.cf-controls button:hover,.cf-controls select:hover{background:#39496a}
.cf-controls :focus-visible{outline:2px solid #8aeadb;outline-offset:1px}
.cf-controls select{margin-left:auto;min-width:44%;max-width:56%}
.cf-controls select:disabled{opacity:.55}
.cf-controls button[aria-pressed=true]{background:#8ae6d5;color:#111c2a;border-color:#8ae6d5}
.cf-controls button[aria-label^="Remove"]::after{content:" ×";color:#a6b5d2}
.cf-controls .cf-control-tabs{position:sticky;top:0;z-index:1;background:#181f2e;padding:12px 0 10px;gap:4px}
.cf-controls .cf-control-tabs:empty{display:none}
.cf-control-tabs button{border-color:transparent;padding:6px 9px;font-weight:600}
.cf-control-tabs button[aria-label]{margin-left:auto;background:transparent;font-size:18px;padding:1px 7px}
.cf-controls .cf-pad-monitor{border-radius:6px;padding:8px;color:#92e7d9;background:#113437}
@media(pointer:coarse){.cf-controls button,.cf-controls select{min-height:38px}}
`;
