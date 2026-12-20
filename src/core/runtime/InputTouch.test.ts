/** @jest-environment jsdom */
/** @module InputTouch.test @description Multi-pointer movement, action edges, capture cleanup and focus loss. */
import { InputActions, PLAYER_ACTIONS } from "./InputActions";
import { platformerInput, spatialInput } from "./InputSettings";
import { mountTouchControls } from "./InputTouch";

function pointer(target: EventTarget, type: string, pointerId: number, x = 80, y = 100, button = 0) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button });
    Object.defineProperty(event, "pointerId", { value: pointerId });
    target.dispatchEvent(event);
    return event;
}

function setup(spatial = false) {
    const container = document.createElement("div");
    document.body.append(container);
    const actions = new InputActions(PLAYER_ACTIONS);
    const onChange = jest.fn();
    const view = mountTouchControls(container, actions, { spatial, onChange });
    const control = (name: string) => container.querySelector<HTMLElement>(`[data-touch-control="${name}"]`)!;
    const move = control("move");
    move.getBoundingClientRect = () => ({ left: 30, top: 50, width: 100, height: 100 } as DOMRect);
    return { container, actions, onChange, view, control, move };
}

afterEach(() => {
    document.body.replaceChildren();
    delete document.body.dataset.inputCapturing;
});

test("2D movement slides through diagonals, crosses the dead zone and keeps independent action fingers", () => {
    const { actions, control, move, view } = setup();
    try {
        expect(control("up")).toBeNull();
        expect(pointer(move, "pointerdown", 1, 42, 100).defaultPrevented).toBe(true);
        pointer(control("run"), "pointerdown", 2);
        pointer(control("jump"), "pointerdown", 3);
        expect(platformerInput(actions)).toEqual({ left: true, right: false, jump: true, down: false, run: true });
        expect(actions.pressed("jump")).toBe(true);
        pointer(window, "pointermove", 1, 140, 35);
        pointer(window, "pointerup", 3);
        expect(actions.pressed("jump")).toBe(false);
        expect(actions.released("jump")).toBe(false);
        expect(platformerInput(actions)).toEqual({ left: false, right: true, jump: true, down: false, run: true });
        pointer(window, "pointermove", 1, 120, 140);
        expect(actions.released("jump")).toBe(true);
        expect(platformerInput(actions).down).toBe(true);
        pointer(window, "pointermove", 1, 85, 97);
        expect(platformerInput(actions)).toEqual({ left: false, right: false, jump: false, down: false, run: true });
        pointer(window, "pointercancel", 2);
        expect(control("run").getAttribute("aria-pressed")).toBe("false");
        expect(actions.held("run")).toBe(false);
    } finally { view.dispose(); }
});

test("3D elevation and movement combine with keyboard input, release independently and reject stray pointers", () => {
    const { actions, control, move, view, onChange } = setup(true);
    try {
        expect(control("jump")).toBeNull();
        actions.setKey("KeyD", true);
        pointer(move, "pointerdown", 1, 110, 70);
        pointer(control("up"), "pointerdown", 2);
        pointer(control("run"), "pointerdown", 3);
        expect(spatialInput(actions)).toEqual({ x: 1, y: 1, z: -1, speed: 7 });
        pointer(move, "pointerdown", 4, 50, 130);
        pointer(window, "pointermove", 4, 35, 100);
        pointer(window, "pointermove", 1, 190, -20);
        expect(onChange).toHaveBeenCalledTimes(3);
        pointer(control("up"), "lostpointercapture", 2);
        pointer(control("down"), "pointerdown", 4);
        pointer(window, "pointerup", 1);
        expect(spatialInput(actions)).toEqual({ x: 1, y: -1, z: 0, speed: 7 });
        view.reset();
        pointer(window, "pointermove", 1, 35, 100);
        expect(spatialInput(actions)).toEqual({ x: 1, y: 0, z: 0, speed: 4 });
    } finally { view.dispose(); }
});

test("interact is immediate and ends on capture loss, blur, reset or disposal", () => {
    const { container, actions, control, view, onChange } = setup();
    const interact = control("interact");
    const edges: boolean[] = [];
    onChange.mockImplementation(() => { edges.push(actions.pressed("interact")); });
    const captures = new Set<number>();
    interact.setPointerCapture = id => { captures.add(id); };
    interact.hasPointerCapture = id => captures.has(id);
    interact.releasePointerCapture = id => { captures.delete(id); };
    for (const release of [
        () => pointer(interact, "lostpointercapture", 1),
        () => window.dispatchEvent(new Event("blur")),
        view.reset, view.dispose
    ]) {
        pointer(interact, "pointerdown", 1);
        expect(interact.getAttribute("aria-pressed")).toBe("true");
        expect(captures.has(1)).toBe(true);
        pointer(window, "pointermove", 1);
        release();
        expect(actions.held("interact")).toBe(false);
        expect(captures.size).toBe(0);
    }
    pointer(interact, "pointerdown", 1);
    pointer(window, "pointerup", 1);
    expect(edges).toEqual([true, false, true, false, true, false, true, false]);
    expect(container.childElementCount).toBe(0);
});

test("key capture and a context click cannot start a touch action", () => {
    const { actions, control, view, onChange } = setup();
    try {
        document.body.dataset.inputCapturing = "1";
        pointer(control("jump"), "pointerdown", 1);
        delete document.body.dataset.inputCapturing;
        pointer(control("jump"), "pointerdown", 1, 20, 10, 2);
        expect(pointer(control("jump"), "contextmenu", 1).defaultPrevented).toBe(true);
        expect(onChange).not.toHaveBeenCalled();
        expect(actions.held("jump")).toBe(false);
    } finally { view.dispose(); }
});
