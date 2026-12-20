/** @jest-environment jsdom */
/** @module LogicEditor.test @description Selection and clipboard operations across objects with real document history. */
import React, { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { BehaviorGraph, behaviorGraphError, starterBehaviorGraph } from "../core/document/BehaviorGraph";
import { gameReference } from "../core/examples/ReferenceProjects";
import { LogicCommands, LogicEditor } from "./LogicEditor";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function open(graph = starterBehaviorGraph(), withPlayer = false) {
    const doc = gameReference();
    doc.nodes.get("goal")!.entity = {behavior:graph};
    if (!withPlayer) doc.nodes.get("player")!.entity = {};
    const dispatcher = new ActionDispatcher(doc);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const commands = createRef<LogicCommands>();
    const render = () => root.render(<LogicEditor dispatcher={dispatcher} initialId="goal" commandRef={commands}
        onSave={()=>{}} onClose={()=>{}}/>);
    dispatcher.onChange(render);
    act(render);
    return {
        host,dispatcher,commands,
        graph:(owner="goal")=>dispatcher.getDocument().nodes.get(owner)!.entity?.behavior,
        dispose() { act(()=>root.unmount()); host.remove(); }
    };
}

let editor: ReturnType<typeof open>;
afterEach(()=>{ editor.dispose(); localStorage.clear(); });

function control(selector:string) {
    const el = editor.host.querySelector<HTMLElement>(selector);
    if (!el) throw new Error("Missing control "+selector);
    return el;
}
const button = (name:string) => act(()=>control('[aria-label="'+name+'"]').click());
const card = (id:string) => '[data-logic-node="'+id+'"]';
const chosen = () => Array.from(editor.host.querySelectorAll<HTMLElement>(".lg-card.chosen"),el=>el.dataset.logicNode);
function key(key:string, ctrlKey=true, target="[data-logic-canvas]") {
    const e = new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key,ctrlKey});
    act(()=>{control(target).dispatchEvent(e);});
    return e.defaultPrevented;
}
function choose(owner:string) {
    act(()=>{
        const el = control(".lg-object") as HTMLSelectElement;
        el.value = owner;
        el.dispatchEvent(new Event("change",{bubbles:true}));
    });
}

test("copy uses the selected subgraph, survives an object switch and places all its internal wires in one undo step",()=>{
    editor = open();
    act(()=>control(card("check")+" button").click());
    act(()=>{control(card("win")+" button").dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}));});
    expect(chosen()).toEqual(["check","win"]);
    button("Copy nodes");
    expect(editor.dispatcher.canUndo()).toBe(false);
    choose("player");
    button("Paste nodes");
    expect(chosen()).toEqual(["branch1","action1"]);
    expect(editor.graph("player")!.nodes[0]).toMatchObject({onTrue:"action1",onFalse:null});
    expect(editor.graph("goal")).toEqual(starterBehaviorGraph());
    const layout = control(card("action1")).style.cssText;
    button("Undo");
    expect(editor.graph("player")).toBeUndefined();
    expect(editor.dispatcher.canUndo()).toBe(false);
    button("Redo");
    expect(control(card("action1")).style.cssText).toBe(layout);
    key("v");
    expect(chosen()).toEqual(["branch2","action2"]);
    expect(editor.graph("player")!.nodes[2]).toMatchObject({onTrue:"action2",onFalse:null});
    expect(behaviorGraphError(editor.graph("player"))).toBeNull();
    key("Delete",false);
    expect(editor.graph("player")!.nodes).toHaveLength(2);
    button("Undo");
    expect(editor.graph("player")!.nodes).toHaveLength(4);
});

test("group duplicate, cut and paste preserve connections, source order and undo boundaries",()=>{
    editor = open();
    act(()=>editor.commands.current!.run("edit.selectAll"));
    expect(chosen()).toHaveLength(5);
    key("d");
    expect(chosen()).toEqual(["event1","action1","branch1","action2","action3"]);
    expect(editor.graph()!.nodes[7]).toMatchObject({onTrue:"action2",onFalse:"action3"});
    button("Undo");
    expect(editor.graph()).toEqual(starterBehaviorGraph());
    key("a");
    key("x");
    expect(editor.graph()!.nodes).toHaveLength(0);
    key("v");
    expect(editor.graph()!.nodes).toHaveLength(5);
    expect(editor.graph()!.nodes[0]).toMatchObject({event:"interact",next:"action1"});
    button("Undo");
    expect(editor.graph()!.nodes).toHaveLength(0);
    button("Undo");
    expect(editor.graph()).toEqual(starterBehaviorGraph());
});

test("graph shortcuts leave text input, native selection and composition alone",()=>{
    editor = open();
    key("c");
    const target = '[aria-label="Search nodes"]';
    control(target).focus();
    for (const command of ["a","c","d","v","x","z"]) expect(key(command,true,target)).toBe(false);
    expect(key("Delete",false,target)).toBe(false);
    act(()=>editor.commands.current!.run("edit.delete"));
    act(()=>{control("[data-logic-canvas]").dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:"Backspace",isComposing:true}));});
    expect(chosen()).toEqual(["interact"]);
    expect(editor.dispatcher.canUndo()).toBe(false);
});

test("framing an individual node or group uses selection bounds while Fit restores the entire graph",()=>{
    editor = open();
    const run = (command:string) => act(()=>editor.commands.current!.run(command));
    Object.defineProperties(control("[data-logic-canvas]"),{clientWidth:{value:800},clientHeight:{value:500}});
    const zoom = () => control('[title="Reset zoom"]').textContent;
    run("view.zoomFit");
    const all = zoom();
    run("view.zoomSelection");
    expect(zoom()).toBe("112%");
    expect(zoom()).not.toBe(all);
    run("view.zoomReset");
    expect(zoom()).toBe("100%");
    act(()=>{control(card("count")+" button").dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}));});
    button("Fit selection");
    expect(zoom()).toBe("112%");
    key("f",false);
    expect(zoom()).toBe(all);
    expect(editor.dispatcher.canUndo()).toBe(false);
});

test("pasting over graph limits reports the problem without writing any partial edits",()=>{
    const graph: BehaviorGraph = {version:1,enabled:true,nodes:Array.from({length:16},(_,i)=>({
        kind:"event",event:"start",other:"any",next:null,id:"e"+i
    }))};
    editor = open(graph);
    key("a"); key("c"); key("v");
    expect(control('[role="alert"]').textContent).toContain("16 event");
    expect(editor.graph()).toEqual(graph);
    expect(editor.dispatcher.canUndo()).toBe(false);
    expect(chosen()).toHaveLength(16);
});

test("native clipboard events use the Logic clipboard and leave fields alone",()=>{
    editor = open();
    const dispatch = (name: string, target = "[data-logic-canvas]") => {
        const event = new Event(name,{ bubbles:true, cancelable:true });
        act(()=>{control(target).dispatchEvent(event);});
        return event.defaultPrevented;
    };
    const count = editor.graph()!.nodes.length;
    expect(dispatch("copy")).toBe(true);
    expect(dispatch("paste",'[aria-label="Search nodes"]')).toBe(false);
    expect(dispatch("paste")).toBe(true);
    expect(editor.graph()!.nodes).toHaveLength(count+1);
    expect(dispatch("cut")).toBe(true);
    expect(editor.graph()!.nodes).toHaveLength(count);
});

test("the player offers valid presets and explains unreachable pasted interactions",()=>{
    editor = open(starterBehaviorGraph(), true);
    key("a"); key("c");
    choose("player");
    const preset = control('[data-logic-preset="interact"]') as HTMLButtonElement;
    expect(preset.disabled).toBe(true);
    expect(preset.textContent).toContain("nearby object");
    expect((control('[data-logic-preset="timer"]') as HTMLButtonElement).disabled).toBe(false);
    key("v");
    expect(control('[role="status"]').textContent).toContain("cannot interact with itself");
    expect((control('[aria-label="Test event"]') as HTMLButtonElement).disabled).toBe(true);
    choose("goal");
    button("Test event");
    expect(control("[data-logic-result]").textContent).toContain("uses = 1");
});
