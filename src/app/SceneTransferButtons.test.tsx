/** @jest-environment jsdom */
/** @module SceneTransferButtons.test @description File picker size checks, stale project guard and browser download behavior. */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { createEmptyDocument } from "../core/document/Document";
import { MAX_PROJECT_CHARS } from "../core/document/projectSize";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { ElectronAPI } from "./ElectronAPI";
import { useExternalScenes } from "./ExternalScenes";
import { SceneTransferButtons } from "./SceneTransferButtons";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function file() {
    const scene = createEmptyDocument();
    scene.metadata.project_name = "Props/Box";
    scene.nodes.set("box", { id: "box", type: "core.rectangle", children: [], layout: {},
        geometry: { x: 0, y: 0, width: 12, height: 12 }, style: { fill: "#888", opacity: 1 } });
    scene.rootNodeUuids = ["box"];
    const content = serializeDocument(scene);
    return { name: "Box.vde", size: content.length, text: jest.fn(async () => content) };
}

test("picker bounds reads and discards a pending import after switching projects", async () => {
    const host = document.createElement("div"), root = createRoot(host);
    const dispatcher = new ActionDispatcher(createEmptyDocument());
    const onMessage = jest.fn(), onImported = jest.fn();
    let current = true;
    try {
        await act(async () => root.render(<SceneTransferButtons dispatcher={dispatcher} prefabId={null}
            isProjectCurrent={() => current} onMessage={onMessage} onImported={onImported} />));
        const input = host.querySelector("input")!;
        const choose = (item: ReturnType<typeof file>) => {
            Object.defineProperty(input, "files", { configurable: true, value: [item] });
            input.dispatchEvent(new Event("change", { bubbles: true }));
        };
        const large = { ...file(), size: MAX_PROJECT_CHARS * 3 + 1 };
        await act(async () => choose(large));
        expect(large.text).not.toHaveBeenCalled();
        expect(onMessage).toHaveBeenCalledWith(expect.stringContaining("size limit"), true);
        const stale = file();
        await act(async () => {
            choose(stale);
            current = false;
        });
        expect(stale.text).toHaveBeenCalledTimes(1);
        expect(dispatcher.getDocument().prefabs).toBeUndefined();
        expect(onImported).not.toHaveBeenCalled();
        expect(onMessage).toHaveBeenCalledTimes(1);
    } finally {
        await act(async () => root.unmount());
    }
});

test("a valid picker result selects the imported prefab, then downloads and releases its URL", async () => {
    const host = document.createElement("div"), root = createRoot(host);
    const dispatcher = new ActionDispatcher(createEmptyDocument());
    const onImported = jest.fn(), onMessage = jest.fn();
    const render = (prefabId: string | null) => root.render(<SceneTransferButtons dispatcher={dispatcher} prefabId={prefabId}
        isProjectCurrent={() => true} onMessage={onMessage} onImported={onImported} />);
    const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
    const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
        await act(async () => render(null));
        const input = host.querySelector("input")!;
        const button = host.querySelectorAll("button")[1];
        expect(button.disabled).toBe(true);
        Object.defineProperty(input, "files", { value: [file()] });
        await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
        const prefab = dispatcher.getDocument().prefabs![0];
        expect(prefab.nodes[0].parent).toBeNull();
        expect(onImported).toHaveBeenCalledWith(prefab.id);
        await act(async () => render(prefab.id));
        expect(button.disabled).toBe(false);
        URL.createObjectURL = jest.fn(() => "blob:scene");
        URL.revokeObjectURL = jest.fn();
        jest.useFakeTimers();
        button.click();
        expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
        expect(click.mock.instances[0]).toMatchObject({ href: "blob:scene", download: "Props_Box.vde" });
        jest.advanceTimersByTime(1000);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:scene");
    } finally {
        jest.useRealTimers();
        click.mockRestore();
        URL.createObjectURL = create;
        URL.revokeObjectURL = revoke;
        await act(async () => root.unmount());
    }
});

test("desktop links expose pause, automatic checks, recovery and offline unlink without changing plain import", async () => {
    const host = document.createElement("div"), root = createRoot(host);
    const dispatcher = new ActionDispatcher(createEmptyDocument());
    const onMessage = jest.fn();
    const content = await file().text();
    const read = jest.fn(async () => ({ content, stamp: "s1", digest: "a".repeat(64) }));
    const stamps = jest.fn(async () => ["s2"]);
    const api: Partial<ElectronAPI> = {
        pickProjectScene: async () => "Props/Box.vde", projectSourceStamps: stamps, readProjectScene: read
    };
    function TestEditor({ enabled = true }: { enabled?: boolean }) {
        const [id, setId] = React.useState<string | null>(null);
        const [, refresh] = React.useReducer(value => value + 1, 0);
        const externalScenes = useExternalScenes({ dispatcher, generation: 1, path: "/game.vde", enabled, refresh });
        return <SceneTransferButtons dispatcher={dispatcher} prefabId={id} isProjectCurrent={() => true}
            externalScenes={externalScenes} onImported={setId} onMessage={onMessage} />;
    }
    const click = (name: string) => act(async () => {
        [...host.querySelectorAll("button")].find(button => button.textContent === name)!.click();
    });
    const tick = () => act(async () => { jest.advanceTimersByTime(2500); });
    const previous = window.electronAPI;
    const draft = document.createElement("textarea");
    try {
        jest.useFakeTimers();
        window.electronAPI = api as ElectronAPI;
        await act(async () => root.render(<TestEditor />));
        await click("Link .vde…");
        expect(host.textContent).toContain("Props/Box.vde");
        const automatic = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        expect(automatic.checked).toBe(true);
        document.body.appendChild(draft);
        draft.focus();
        await tick();
        draft.blur();
        window.dispatchEvent(new Event("pointerdown"));
        await tick();
        window.dispatchEvent(new Event("pointerup"));
        expect(stamps).not.toHaveBeenCalled();
        await act(async () => automatic.click());
        await tick();
        expect(stamps).not.toHaveBeenCalled();
        read.mockRejectedValueOnce(new Error("Restore the missing file."));
        await act(async () => automatic.click());
        expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/missing/);
        await click("Sync now");
        expect(host.textContent).toContain("Up to date");
        expect(host.querySelector('[role="alert"]')).toBeNull();
        const revised = deserializeDocument(content);
        const box = revised.nodes.get("box")!;
        revised.nodes.set("lid", { ...box, id: "lid", parent: box.id, children: [] });
        box.children = ["lid"];
        read.mockResolvedValueOnce({ content: serializeDocument(revised), stamp: "s2", digest: "b".repeat(64) });
        await tick();
        expect(host.querySelector('[role="status"]')!.textContent).toContain("1 added");
        expect(dispatcher.getDocument().prefabs![0].nodes).toHaveLength(2);
        box.type = "core.ellipse";
        read.mockResolvedValueOnce({ content: serializeDocument(revised), stamp: "s3", digest: "c".repeat(64) });
        await click("Sync now");
        expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/changed type/);
        expect(dispatcher.getDocument().prefabs![0].nodes[0].type).toBe("core.rectangle");
        await click("Sync now");
        expect(host.querySelector('[role="alert"]')).toBeNull();
        expect(host.querySelector('[role="status"]')!.textContent).toContain("1 removed");
        await act(async () => root.render(<TestEditor enabled={false} />));
        await tick();
        expect(stamps).toHaveBeenCalledTimes(2);
        delete window.electronAPI;
        await act(async () => root.render(<TestEditor />));
        await click("Unlink");
        expect(dispatcher.getDocument().prefabs![0].source).toBeUndefined();
        expect(host.textContent).not.toContain("Props/Box.vde");
        expect(host.textContent).toContain("Import .vde");
    } finally {
        await act(async () => root.unmount());
        draft.remove();
        window.electronAPI = previous;
        jest.useRealTimers();
    }
});

test("linked scene review can cancel, dismiss a disk revision, then adopt a shared definition in one undoable change", async () => {
    const host = document.createElement("div"), root = createRoot(host);
    const dispatcher = new ActionDispatcher(createEmptyDocument()), onMessage = jest.fn();
    const content = deserializeDocument(await file().text());
    content.nodes.get("box")!.style.fill = "$ink";
    const disk = (revision: string, fill: string) => {
        content.variables.ink = { type: "color", value: fill };
        return { content: serializeDocument(content), stamp: revision, digest: revision.repeat(64) };
    };
    let current = disk("a", "#f00");
    const stamps = jest.fn(async () => [current.stamp]);
    const api: Partial<ElectronAPI> = {
        pickProjectScene: async () => "scene.vde", projectSourceStamps: stamps, readProjectScene: async () => current
    };
    function Editor() {
        const [id, setId] = React.useState<string | null>(null);
        const [, refresh] = React.useReducer(value => value + 1, 0);
        const externalScenes = useExternalScenes({ dispatcher, generation: 1, path: "/game.vde", enabled: true, refresh });
        return <SceneTransferButtons dispatcher={dispatcher} prefabId={id} isProjectCurrent={() => true}
            externalScenes={externalScenes} onImported={setId} onMessage={onMessage} />;
    }
    const button = (name: string) => [...host.querySelectorAll("button")].find(button => button.textContent === name)!;
    const click = (name: string) => act(async () => button(name).click());
    const panel = () => host.querySelector('[aria-label="Scene conflicts"]');
    const previous = window.electronAPI;
    try {
        jest.useFakeTimers();
        window.electronAPI = api as ElectronAPI;
        document.body.appendChild(host);
        await act(async () => root.render(<Editor />));
        await click("Link .vde…");
        const before = serializeDocument(dispatcher.getDocument());
        current = disk("b", "#0ff");
        await act(async () => { jest.advanceTimersByTime(2500); });
        expect(panel()).toBeNull();
        await click("Review conflicts");
        expect(panel()?.textContent).toMatch(/Shared design token.*ink/);
        expect(panel()?.textContent).toContain("#f00");
        expect(panel()?.textContent).toContain("#0ff");
        expect(button("Apply and sync").disabled).toBe(true);
        await act(async () => { jest.advanceTimersByTime(5000); });
        expect(stamps).toHaveBeenCalledTimes(1);
        await click("Cancel review");
        expect(panel()).toBeNull();
        await click("Keep snapshot");
        expect(host.textContent).toMatch(/snapshot retained/);
        expect(serializeDocument(dispatcher.getDocument())).toBe(before);
        await click("Sync now");
        await act(async () => {
            const select = host.querySelector<HTMLSelectElement>('[aria-label="Decision 1"]')!;
            select.value = "incoming";
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(button("Apply and sync").disabled).toBe(false);
        await click("Apply and sync");
        expect(panel()).toBeNull();
        expect(host.textContent).toContain("Up to date");
        expect(dispatcher.getDocument().variables.ink.value).toBe("#0ff");
        expect(onMessage).toHaveBeenCalledWith(expect.stringContaining("Scene conflicts resolved"));
        dispatcher.undo();
        expect(serializeDocument(dispatcher.getDocument())).toBe(before);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        window.electronAPI = previous;
        jest.useRealTimers();
    }
});

test("plain imports offer conflict choices without a desktop bridge and keep the selected host value", async () => {
    const host = document.createElement("div"), root = createRoot(host);
    const doc = createEmptyDocument();
    doc.variables.ink = { type: "color", value: "#eee" };
    const dispatcher = new ActionDispatcher(doc), onImported = jest.fn();
    const content = deserializeDocument(await file().text());
    content.nodes.get("box")!.style.fill = "$ink";
    content.variables.ink = { type: "color", value: "#fff" };
    const picked = { ...file(), text: async () => serializeDocument(content) };
    try {
        await act(async () => root.render(<SceneTransferButtons dispatcher={dispatcher} prefabId={null}
            isProjectCurrent={() => true} onMessage={jest.fn()} onImported={onImported} />));
        const input = host.querySelector("input")!;
        Object.defineProperty(input, "files", { value: [picked] });
        await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
        expect(dispatcher.getDocument().prefabs).toBeUndefined();
        await act(async () => {
            const select = host.querySelector("select")!;
            select.value = "local";
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Apply and import")!.click());
        expect(onImported).toHaveBeenCalledWith(dispatcher.getDocument().prefabs![0].id);
        expect(dispatcher.getDocument().variables.ink.value).toBe("#eee");
    } finally {
        await act(async () => root.unmount());
    }
});
