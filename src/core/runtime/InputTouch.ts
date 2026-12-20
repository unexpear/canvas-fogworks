/** @module InputTouch @description Multi-pointer movement and action controls shared by Play and the exported players. */
import { InputActions } from "./InputActions";
import { onInputFocusLoss } from "./InputKeyboard";

const styles = `
.cf-touch {
    position:absolute; inset:0; pointer-events:none; container-type:size;
    user-select:none; -webkit-touch-callout:none; -webkit-tap-highlight-color:transparent;
}
.cf-touch [data-touch-control] {
    box-sizing:border-box; touch-action:none; pointer-events:auto;
    background:#151828cf; border:1px solid #d8e1ff99; color:#fff;
    box-shadow:0 3px 10px #07091940,inset 0 0 0 2px #080b1b50;
}
.cf-touch [data-touch-control="move"] {
    position:absolute; left:max(env(safe-area-inset-left),clamp(8px,4cqw,36px));
    bottom:max(env(safe-area-inset-bottom),clamp(8px,5cqh,32px));
    width:clamp(92px,min(34cqw,43cqh),144px); aspect-ratio:1; border-radius:50%;
    background:radial-gradient(circle,#15182880 42%,#151828cc 44%); display:grid; place-items:center;
}
.cf-touch .cf-knob {
    width:44%; aspect-ratio:1; border-radius:50%; background:#bcaeffcf; pointer-events:none;
    border:1px solid #f8f6ff; box-shadow:0 3px 6px #090b2066,inset 0 0 0 4px #6850bd66;
}
.cf-touch [data-active] .cf-knob { background:#ded6ff }
.cf-touch .cf-arrow {
    position:absolute; box-sizing:border-box; width:7%; height:7%; border:solid #f6f5ff; border-width:2px 2px 0 0;
    pointer-events:none; transform:rotate(var(--angle)) translateY(-505%) rotate(-45deg);
}
.cf-touch .cf-actions {
    position:absolute; right:max(env(safe-area-inset-right),clamp(8px,4cqw,36px));
    bottom:max(env(safe-area-inset-bottom),clamp(8px,5cqh,32px));
    display:grid; grid-template-columns:repeat(2,1fr); grid-template-rows:repeat(2,1fr);
    width:clamp(132px,min(43cqw,50cqh),174px); height:clamp(100px,min(33cqw,39cqh),138px);
    gap:clamp(6px,2cqw,10px);
}
.cf-touch button[data-touch-control] {
    appearance:none; cursor:pointer; padding:0; margin:0; min-width:0; border-radius:18px;
    display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px;
    font:600 clamp(11px,min(3cqw,4cqh),13px)/1.1 system-ui,sans-serif; letter-spacing:0;
}
.cf-touch button svg { width:1.45em; height:1.45em; pointer-events:none }
.cf-touch button[data-touch-control="jump"] {
    grid-column:2; grid-row:1/3; align-self:center; aspect-ratio:1; width:100%;
    border-radius:50%; background:#473787eb; border-color:#ded4ff;
}
.cf-touch button[data-touch-control="interact"] { border-color:#92f5d4; color:#b0ffe4 }
.cf-touch button[data-touch-control][aria-pressed="true"] {
    background:#d7ccff; color:#17102e; border-color:#fff; box-shadow:0 0 0 3px #b6a0ff77;
}
`;

/** Reserve a lower shelf or side margins when the host supports container queries. */
const dockStyles = `
.cf-play-area:has(.cf-touch) { container:play-area / size; background:#101523 }
body:has(#touch-layer .cf-touch) #input-summary { display:none }
@container play-area (min-height:340px) {
    .cf-play-area:has(.cf-touch) > :is(#game,#scene,#text,.cf-play-surface) {
        height:calc(100% - clamp(122px,26cqh,156px));
    }
    .cf-touch { top:auto; height:clamp(122px,26cqh,156px); box-shadow:inset 0 1px #364059 }
    .cf-touch [data-touch-control="move"] { width:calc(100cqh - 24px); bottom:12px }
    .cf-touch .cf-actions { width:clamp(132px,42cqw,174px); height:calc(100cqh - 24px); bottom:12px }
}
@container play-area (max-height:339.99px) and (min-width:570px) {
    .cf-play-area:has(.cf-touch) > :is(#game,#scene,#text,.cf-play-surface) {
        width:calc(100% - 274px); margin-left:116px;
    }
    .cf-touch [data-touch-control="move"] { left:12px; width:92px }
    .cf-touch .cf-actions { right:12px; width:134px }
}
`;

const icons = {
    jump: "M5 12l7-7 7 7M12 5v14M6 22h12",
    run: "M5 5l7 7-7 7M13 5l7 7-7 7",
    interact: "M8 3H4v5M16 3h4v5M8 21H4v-5M16 21h4v-5M8 12h8M12 8v8",
    up: "M5 14l7-7 7 7M5 19l7-7 7 7",
    down: "M5 5l7 7 7-7M5 10l7 7 7-7"
};

function actionButton(name: keyof typeof icons): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.touchControl = name;
    button.setAttribute("aria-pressed", "false");
    // These duplicate the user's named keyboard controls. Touch should not move keyboard focus.
    button.tabIndex = -1;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 24 24");
    path.setAttribute("d", icons[name]);
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "2");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("fill", "none");
    svg.append(path);
    button.append(svg, name[0].toUpperCase() + name.slice(1));
    return button;
}

export function mountTouchControls(container: HTMLElement, actions: InputActions, options: {
    spatial: boolean; onChange: () => void;
}): { reset(): void; dispose(): void } {
    const root = document.createElement("div");
    root.className = "cf-touch";
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "Touch controls");
    const style = document.createElement("style");
    style.textContent = styles + (globalThis.CSS?.supports?.("container-type", "size")
        && CSS.supports("selector(:has(*))") ? dockStyles : "");
    const stick = document.createElement("div");
    stick.dataset.touchControl = "move";
    stick.setAttribute("role", "img");
    stick.setAttribute("aria-label", options.spatial ? "Drag to move" : "Drag left or right to move, up to jump or down for game actions");
    for (const angle of [0, 90, 180, 270]) {
        const arrow = document.createElement("span");
        arrow.className = "cf-arrow";
        arrow.style.setProperty("--angle", angle + "deg");
        stick.append(arrow);
    }
    const knob = document.createElement("div");
    knob.className = "cf-knob";
    stick.append(knob);
    const buttons = document.createElement("div");
    buttons.className = "cf-actions";
    const controls = options.spatial ? ["run", "up", "interact", "down"] as const : ["run", "jump", "interact"] as const;
    buttons.append(...controls.map(actionButton));
    root.append(style, stick, buttons);
    container.append(root);

    const pointers = new Map<number, HTMLElement>();
    let horizontal = "", vertical = "";
    function publish() {
        const held = new Set<string>();
        for (const control of pointers.values()) {
            if (control === stick) {
                if (horizontal) held.add(horizontal);
                if (vertical) held.add(vertical);
            } else held.add(control.dataset.touchControl!);
        }
        actions.setSource("touch", [...held]);
        options.onChange();
    }

    function move(event: PointerEvent) {
        if (pointers.get(event.pointerId) !== stick) return;
        const { left, top, width, height } = stick.getBoundingClientRect();
        const x = event.clientX - left - width / 2;
        const y = event.clientY - top - height / 2;
        const distance = Math.hypot(x, y);
        const scale = Math.min(1, width * 0.26 / Math.max(1, distance));
        knob.style.transform = `translate(${x * scale}px,${y * scale}px)`;
        // Split the circle into eight sectors. Dragging past the rim keeps the same direction.
        const outside = width > 0 && distance > width * 0.11;
        const threshold = distance * Math.sin(Math.PI / 8);
        const nextX = outside && Math.abs(x) > threshold ? (x < 0 ? "left" : "right") : "";
        const nextY = outside && Math.abs(y) > threshold ? (y > 0 ? "back" : options.spatial ? "forward" : "jump") : "";
        if (nextX === horizontal && nextY === vertical) return;
        horizontal = nextX;
        vertical = nextY;
        publish();
    }

    function press(event: PointerEvent) {
        if (event.button !== 0 || document.body.dataset.inputCapturing === "1") return;
        const control = (event.target as Element).closest<HTMLElement>("[data-touch-control]");
        if (!control || pointers.has(event.pointerId) || control.hasAttribute("data-active")) return;
        event.preventDefault();
        pointers.set(event.pointerId, control);
        control.dataset.active = "";
        // Window listeners also handle synthetic events or hosts without capture support.
        try { control.setPointerCapture?.(event.pointerId); } catch { /* pointer already ended */ }
        if (control === stick) move(event);
        else { control.setAttribute("aria-pressed", "true"); publish(); }
    }

    function release(id: number, control: HTMLElement) {
        pointers.delete(id);
        delete control.dataset.active;
        if (control.hasPointerCapture?.(id)) control.releasePointerCapture(id);
        if (control === stick) {
            horizontal = vertical = "";
            knob.style.transform = "";
        } else control.setAttribute("aria-pressed", "false");
    }
    function finish(event: PointerEvent) {
        const control = pointers.get(event.pointerId);
        if (!control) return;
        release(event.pointerId, control);
        publish();
    }
    function reset() {
        if (!pointers.size) return;
        for (const [id, control] of pointers) release(id, control);
        publish();
    }

    const listeners = new AbortController();
    const { signal } = listeners;
    root.addEventListener("contextmenu", event => event.preventDefault(), { signal });
    root.addEventListener("pointerdown", press, { signal });
    root.addEventListener("lostpointercapture", finish, { signal, capture: true });
    window.addEventListener("pointermove", move, { signal, capture: true });
    window.addEventListener("pointerup", finish, { signal, capture: true });
    window.addEventListener("pointercancel", finish, { signal, capture: true });
    const removeFocusListener = onInputFocusLoss(reset);
    return { reset, dispose() {
        listeners.abort();
        removeFocusListener();
        root.remove();
        reset();
    } };
}
