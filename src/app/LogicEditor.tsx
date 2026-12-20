/** @module LogicEditor @description No-code behavior workspace for local and reusable 2D and 3D gameplay graphs. */
import React, { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { AddNodeAction } from "../core/actions/AddNodeAction";
import { SetBehaviorAssetsAction } from "../core/actions/SetBehaviorAssetsAction";
import { SetBehaviorFunctionsAction } from "../core/actions/SetBehaviorFunctionsAction";
import { SetGameplayVariablesAction } from "../core/actions/SetGameplayVariablesAction";
import { UpdateNodeContentAction } from "../core/actions/UpdateNodeContentAction";
import { BehaviorGraph, BehaviorNode, behaviorGraphError, BEHAVIOR_EVENT_LIMIT, BEHAVIOR_NODE_LIMIT } from "../core/document/BehaviorGraph";
import { behaviorDataBindingsError } from "../core/document/BehaviorDataBindings";
import { resolveBehavior } from "../core/document/BehaviorAssets";
import type { Entity } from "../core/document/Entity";
import { BehaviorNodeFields } from "./BehaviorGraphPanel";
import { GameplayVariablesPanel } from "./GameplayVariablesPanel";
import { BehaviorFunctionsPanel } from "./BehaviorFunctionsPanel";
import { LogicCanvas, LogicCanvasHandle } from "./LogicCanvas";
import type { LogicPoint } from "./LogicLayout";
import { LogicLibrary, LogicIcon, logicColor, nodeIcon } from "./LogicLibrary";
import { addLogicNode, connectLogic, LogicItem, LogicPort, logicCatalog, logicPorts, logicPresets, logicTitle, logicVersion, pasteLogicNodes, playerEventIssue, removeLogicNodes } from "./LogicModel";
import { LogicPreviewResult, runLogicPreview } from "./LogicPreview";
import { logicStyles } from "./LogicStyles";

export interface LogicCommands { run(command:string):void; }
interface Props {
    commandRef?:React.Ref<LogicCommands>;
    dispatcher: ActionDispatcher;
    initialId: string|null;
    onClose: () => void;
    onSave: () => void;
    fileStatus?: string;
}
const BLANK: BehaviorGraph = {version:1,enabled:true,nodes:[]};
type ObjectOption = {id:string; label:string; scripted:boolean};
type Entry = Extract<BehaviorNode,{kind:"event"}>;
type LogicClip = {nodes:BehaviorNode[]; positions:Map<string,LogicPoint>};
const FIELD = "input,textarea,select,[contenteditable]";

export function LogicEditor(props:Props) {
    const {dispatcher,initialId} = props;
    const dialog = useRef<HTMLDialogElement>(null);
    const [id,setId] = useState(initialId);
    const [clip,setClip] = useState<LogicClip>();
    const doc = dispatcher.getDocument();
    const objects = [...doc.nodes.values()].map(n=>({
        id:n.id, label:n.name || n.type.replace(/^core\./,"")+" · "+n.id.slice(0,8),
        scripted:!!(n.entity?.behavior || n.entity?.behaviorAssetId)
    })).sort((a,b)=>Number(b.scripted)-Number(a.scripted));
    const owner = id && doc.nodes.has(id) ? id : objects[0]?.id;
    useLayoutEffect(()=>{ if(!id && owner) setId(owner); },[id,owner]);
    useLayoutEffect(()=>{
        const el = dialog.current!;
        if (el.showModal) el.showModal();
        else el.open = true;
        (el.querySelector<HTMLElement>(".lg-workspace") ?? el).focus();
        return ()=>el.close?.();
    },[]);
    const create = () => {
        const action = new AddNodeAction(doc,"core.rectangle",100,100,72,72,"#8975ed");
        if (dispatcher.dispatchAction(action).success) setId(action.getCreatedNodeId());
    };
    return <dialog className="lg-editor" aria-label="Logic editor" ref={dialog} tabIndex={-1}
        onCancel={e=>{e.preventDefault();props.onClose();}} onMouseMove={e=>e.stopPropagation()}
        onMouseUp={e=>e.stopPropagation()} onKeyUp={e=>e.stopPropagation()}>
        <style>{logicStyles}</style>
        {owner ? <LogicWorkspace key={owner} {...props} owner={owner} objects={objects} choose={setId} clip={clip} setClip={setClip}/> :
            <div className="lg-no-object" onKeyDown={e=>{e.stopPropagation();if(e.key==="Escape")props.onClose();}}>
                <LogicIcon name="logic" size={40}/><h2>Give an object some logic</h2>
                <p>Start with a square, then choose an example or build your own event graph.</p>
                <div className="lg-row"><button onClick={props.onClose}>Back to scene</button>
                    <button className="lg-primary" onClick={create}><LogicIcon name="plus"/>Add a square</button></div>
                {dispatcher.canRedo() && <button onClick={()=>dispatcher.redo()}>Redo</button>}
            </div>}
    </dialog>;
}

function LogicWorkspace({dispatcher,owner,objects,choose,onClose,onSave,fileStatus,commandRef,clip,setClip}: Props & {
    owner:string; objects:ObjectOption[]; choose:(id:string)=>void;
    clip?:LogicClip; setClip:(value:LogicClip)=>void;
}) {
    const doc = dispatcher.getDocument();
    const subject = doc.nodes.get(owner)!;
    const entity = subject.entity ?? {};
    const {behavior,behaviorAssetId,...rest} = entity;
    const assets = doc.behaviorAssets ?? [], variables = doc.gameplayVariables ?? [], functions = doc.behaviorFunctions ?? [];
    const shared = assets.find(a=>a.id===behaviorAssetId);
    const graph = resolveBehavior(doc,entity) ?? BLANK;
    const events = graph.nodes.filter((n):n is Entry => n.kind==="event");
    const canvas = useRef<LogicCanvasHandle>(null);
    // Adding the first node or switching objects removes the previously focused button.
    const workspace = useRef<HTMLDivElement>(null);
    useLayoutEffect(()=>{
        const el = workspace.current!;
        if (!el.contains(document.activeElement)) el.focus({preventScroll:true});
    });
    const [selection,select] = useState<string[]>(()=>graph.nodes.slice(0,1).map(n=>n.id));
    const [tab,setTab] = useState<"Details"|"Data"|"Graph">("Details");
    const [error,setError] = useState("");
    const [entryId,setEntryId] = useState("");
    const [preview,test] = useState<LogicPreviewResult>();
    const [palette,setPalette] = useState(true);
    const [details,setDetails] = useState(true);
    const selected = graph.nodes.filter(n=>selection.includes(n.id));
    const node = selected.length===1 ? selected[0] : undefined;
    const event = events.find(n=>n.id===entryId) ?? events[0];
    const ownerIssue = entity.player ? events.map(playerEventIssue).find(Boolean) : undefined;
    const entryIssue = entity.player && event ? playerEventIssue(event) : undefined;
    const layoutKey = JSON.stringify([doc.metadata.date,shared?"shared":"local",shared?.id ?? owner]);
    const catalog = logicCatalog(variables,functions);
    const items = catalog.map(item=> {
        if (entity.player && item.id==="event-interact") return {...item,disabled:playerEventIssue(item.create("event"))};
        if (graph.nodes.length>=BEHAVIOR_NODE_LIMIT) return {...item,disabled:"The graph has reached 64 nodes."};
        if (item.kind==="event" && events.length>=BEHAVIOR_EVENT_LIMIT) return {...item,disabled:"The graph has reached 16 events."};
        return item;
    });
    const pick = (ids:string[]) => {
        select(ids); setTab("Details"); setError("");
        const entry = events.find(n=>ids.includes(n.id));
        if (entry) setEntryId(entry.id);
    };
    useLayoutEffect(()=>{
        if (selected.length!==selection.length) select(selected.map(n=>n.id));
    },[graph]);
    useLayoutEffect(()=>{test(undefined);setError("");},[graph,entity.player,doc.gameplayVariables,doc.behaviorFunctions]);
    const bind = (next:Entity) => dispatcher.dispatchAction(new UpdateNodeContentAction(doc,owner,{entity:next})).success;
    const save = (candidate:BehaviorGraph) => {
        if (candidate === graph) return true;
        const next = {...candidate,version:logicVersion(candidate)};
        const problem = behaviorGraphError(next) ?? behaviorDataBindingsError(next,variables,[],functions);
        if (problem) {setError(problem); return false;}
        const saved = shared
            ? dispatcher.dispatchAction(new SetBehaviorAssetsAction(doc,assets.map(a=>a.id===shared.id?{...a,graph:next}:a))).success
            : bind({...rest,behavior:next});
        setError(saved?"":"This object could not accept the change.");
        return saved;
    };
    const add = (item:LogicItem,from?:{id:string; port:LogicPort}) => {
        if (item.disabled) return null;
        const next = addLogicNode(graph,item,from);
        if (!save(next.graph)) return null;
        pick([next.id]); return next.id;
    };
    const remove = () => {
        if (selected.length && save(removeLogicNodes(graph,new Set(selection)))) select([]);
    };
    const capture = ():LogicClip|undefined => selected.length && canvas.current
        ? {nodes:selected,positions:canvas.current.capture()} : undefined;
    const copy = () => {
        const snapshot = capture();
        if (snapshot) { setClip(snapshot); setError(""); }
    };
    const paste = (snapshot:LogicClip|undefined) => {
        if (!snapshot) return;
        const next = pasteLogicNodes(graph,snapshot.nodes);
        if (!save(next.graph)) return;
        const positions = new Map<string,LogicPoint>();
        for (const [source,point] of snapshot.positions) positions.set(next.ids.get(source)!,point);
        canvas.current?.place(positions);
        pick([...next.ids.values()]);
        const entry = snapshot.nodes.find(n=>n.kind==="event");
        if (entry) setEntryId(next.ids.get(entry.id)!);
    };
    const duplicate = () => paste(capture());
    const selectAll = () => pick(graph.nodes.map(n=>n.id));
    const history = (redo:boolean) => {
        canvas.current?.cancel();
        if (redo) dispatcher.redo(); else dispatcher.undo();
        setError("");
    };
    const share = () => {
        let i=1;
        while(assets.some(a=>a.id==="graph"+i)) i++;
        const id="graph"+i;
        if (!dispatcher.dispatchAction(new SetBehaviorAssetsAction(doc,[...assets,{id,name:"Graph "+i,graph}],
            {nodeId:owner,entity:{...rest,behaviorAssetId:id}})).success) setError("Could not share the graph.");
    };
    const run = () => {
        if (graph.enabled && event) {setError("");test(runLogicPreview(doc,owner,event,preview));}
    };
    useImperativeHandle(commandRef,()=>({
        run(command) {
            if (command.startsWith("edit.") && document.activeElement?.closest(FIELD)) return;
            switch (command) {
                case "edit.undo": history(false); break;
                case "edit.redo": history(true); break;
                case "edit.delete": remove(); break;
                case "edit.duplicate": duplicate(); break;
                case "edit.selectAll": selectAll(); break;
                case "edit.deselect": canvas.current?.cancel(); pick([]); break;
                case "view.zoomIn": canvas.current?.zoom(1.2); break;
                case "view.zoomOut": canvas.current?.zoom(1/1.2); break;
                case "view.zoomReset": canvas.current?.resetZoom(); break;
                case "view.zoomFit": canvas.current?.fit(); break;
                case "view.zoomSelection": canvas.current?.fitSelection(); break;
            }
        }
    }));
    const onKey = (e:React.KeyboardEvent) => {
        e.stopPropagation();
        if (e.defaultPrevented || e.nativeEvent.isComposing) return;
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        if (key==="escape") {
            e.preventDefault();
            if (!canvas.current?.cancel()) onClose();
        } else if (mod && key==="s") { e.preventDefault();onSave(); }
        else if (!(e.target as HTMLElement).closest(FIELD)) {
            if (mod && (key==="z" || key==="y")) history(e.shiftKey || key==="y");
            else if (mod && key==="a") selectAll();
            else if (mod && key==="c") copy();
            else if (mod && key==="v") paste(clip);
            else if (mod && key==="x") {copy();remove();}
            else if (mod && key==="d") duplicate();
            else if (key==="delete" || key==="backspace") remove();
            else if (!mod && key==="f") {
                if (e.shiftKey) canvas.current?.fitSelection(); else canvas.current?.fit();
            }
            else return;
            e.preventDefault();
        }
    };
    const destinations = new Map(objects.map(o=>[o.id,o.label]));
    const path = preview?.nodeIds ?? [];
    const active = new Set<string>();
    const collect = (n:BehaviorNode) => {
        if (active.has(n.id)) return;
        active.add(n.id);
        for (const p of logicPorts(n)) {
            const target = graph.nodes.find(t=>t.id===p.target);
            if (target) collect(target);
        }
    };
    events.forEach(collect);
    const isolated = graph.nodes.length-active.size;
    // Native Edit menu roles may send a clipboard event without a keydown.
    // Leave text fields alone and keep graph data within the current Logic session.
    const clipboard = (e:React.ClipboardEvent) => {
        if (e.defaultPrevented || (e.target as HTMLElement).closest(FIELD)) return;
        e.preventDefault();
        if (e.type === "paste") paste(clip);
        else {
            copy();
            if (e.type === "cut") remove();
        }
    };
    return <div className="lg-workspace" ref={workspace} tabIndex={-1} onKeyDown={onKey}
        onCopy={clipboard} onCut={clipboard} onPaste={clipboard}>
        <header className="lg-top">
            <div className="lg-brand"><span><LogicIcon name="logic" size={20}/></span>Logic</div>
            <select aria-label="Logic object" className="lg-object" value={owner} onChange={e=>choose(e.target.value)}>
                {objects.map(o=><option key={o.id} value={o.id}>{o.label}{o.scripted?"  •":""}</option>)}
            </select>
            <div className="lg-group">
                <button title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!dispatcher.canUndo()} onClick={()=>history(false)}><LogicIcon name="undo"/></button>
                <button title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!dispatcher.canRedo()} onClick={()=>history(true)}><LogicIcon name="redo"/></button>
            </div>
            <button aria-label="Save project" title="Save project" onClick={onSave}><LogicIcon name="save"/><span>Save</span></button>
            <div className="lg-space"/>
            {events.length>0 && <div className="lg-test">
                <select aria-label="Test entry" value={event.id} onChange={e=>setEntryId(e.target.value)}>
                    {events.map(n=><option key={n.id} value={n.id}>{logicTitle(n)}{events.length>1?" · "+(n.name??n.id):""}</option>)}
                </select>
                <button aria-label="Test event" disabled={!graph.enabled || !!entryIssue} title={entryIssue ?? "Simulate an event with a nearby player"} onClick={run}>
                    <LogicIcon name="play" size={14}/>Test event
                </button>
            </div>}
            <button className="lg-done" title="Back to scene (Esc)" onClick={onClose}>Done<LogicIcon name="close"/></button>
        </header>
        <div className="lg-main">
            {palette && <aside className="lg-left">
                <div className="lg-row"><h2>Node library</h2><button title="Hide library" onClick={()=>setPalette(false)}><LogicIcon name="panel"/></button></div>
                <LogicLibrary items={items} onPick={item=>canvas.current?.insert(item)}/>
            </aside>}
            <main className="lg-center">
                <div className="lg-canvas-title">
                    {!palette && <button onClick={()=>setPalette(true)} title="Show library"><LogicIcon name="panel"/>Library</button>}
                    <LogicIcon name="nodes" size={14}/><strong>Event graph</strong>
                    {shared && <button className="lg-badge" onClick={()=>{setTab("Graph");setDetails(true);}}>Shared · {shared.name}</button>}
                    <div className="lg-space"/>
                    {graph!==BLANK && <label className="lg-enable"><input type="checkbox" checked={graph.enabled}
                        onChange={e=>save({...graph,enabled:e.target.checked})}/>{graph.enabled?"Enabled":"Disabled"}</label>}
                    {!details && <button title="Show inspector" onClick={()=>setDetails(true)}><LogicIcon name="panel"/>Details</button>}
                </div>
                <LogicCanvas key={layoutKey} ref={canvas} graph={graph} layoutKey={layoutKey}
                    items={items} selected={selected.map(n=>n.id)} visited={path} onPick={pick} onAdd={add}
                    onConnect={(from,id)=>save(connectLogic(graph,from.id,from.port,id))}
                    empty={graph.nodes.length===0 && <div className="lg-intro">
                        <div className="lg-start">
                            <h1>Build your first behavior</h1>
                            <p>Choose an example or drag an event from the library.</p>
                            <div className="lg-examples">
                                {logicPresets.map(p=>{
                                    const issue = entity.player ? playerEventIssue(p.create().nodes[0]) : undefined;
                                    return <button key={p.id} data-logic-preset={p.id} disabled={!!issue} title={issue}
                                        onClick={()=>{const next=p.create();if(save({...next,enabled:graph.enabled}))pick([next.nodes[0].id]);}}>
                                        <span><LogicIcon name={p.id==="timer"?"delay":p.id==="checkpoint"?"checkpoint":p.id==="pickup"?"score":"event"}/>{p.title}</span>
                                        <small>{issue ?? p.description}</small>
                                    </button>;
                                })}
                            </div>
                            <button className="lg-primary" onClick={()=>canvas.current?.insert(items.find(i=>i.id==="event-start")!)}>
                                <LogicIcon name="plus"/>Start with On start
                            </button>
                        </div>
                    </div>}/>
                {ownerIssue && <div className="lg-feedback error" role="status">{entryIssue ?? ownerIssue}</div>}
                {error && <div className="lg-feedback error" role="alert">{error}<button onClick={()=>setError("")} title="Dismiss"><LogicIcon name="close"/></button></div>}
                {preview && <div className={"lg-feedback"+(preview.error?" error":"")} data-logic-result="" aria-live="polite">
                    <span className="lg-run">Test {preview.runs}</span>
                    <strong>{preview.error ?? preview.message}</strong>
                    <div className="lg-space"/>
                    <span>{Number(preview.time.toFixed(2))} s</span>
                    <button title="Clear test values and trace" onClick={()=>test(undefined)}><LogicIcon name="reset"/>Reset</button>
                </div>}
            </main>
            {details && <aside className="lg-right">
                <div className="lg-tabs">
                    {(["Details","Data","Graph"] as const).map(t=><button key={t} aria-pressed={t===tab} onClick={()=>setTab(t)}>{t}</button>)}
                    <button title="Hide inspector" onClick={()=>setDetails(false)}><LogicIcon name="panel"/></button>
                </div>
                <div className="lg-scroll" hidden={tab!=="Details"}>
                    {node ? <>
                        <div className="lg-node-title" style={{color:logicColor(node.kind)}}><LogicIcon name={nodeIcon(node)} size={19}/>{logicTitle(node)}</div>
                        <p>{catalog.find(i=>i.title===logicTitle(node))?.description}</p>
                        {!active.has(node.id) && <p className="lg-warn">Connect this node to an event to run it.</p>}
                        <div className="lg-fields">
                            <BehaviorNodeFields node={node} graph={graph} variables={variables} functions={functions} objects={destinations}
                                replace={next=>save({...graph,nodes:graph.nodes.map(n=>n.id===next.id?next:n)})}/>
                        </div>
                    </> : selected.length ? <>
                        <div className="lg-node-title"><LogicIcon name="nodes" size={19}/>{selected.length} nodes selected
                            <button aria-label="Fit selection" title="Fit selection (Shift+F)" onClick={()=>canvas.current?.fitSelection()}><LogicIcon name="fit"/></button>
                        </div>
                        <p>Drag a selected card to move the group. Copy keeps the wires between selected nodes. Paste here or switch objects first.</p>
                    </> : graph.nodes.length ? <>
                        <h2>Select a node</h2>
                        <p>Click a card to edit it or Shift-drag on the grid to select a group.</p>
                        <button onClick={selectAll}>Select all nodes</button>
                    </> : <><h2>Connect your logic</h2>
                        <p>Start with an event. Drag a wire from its output to another node, or release it on the grid to choose what happens next.</p>
                        <p>Use the Data tab for variables and functions. Share a behavior across objects from the Graph tab.</p></>}
                    {(selected.length>0 || clip) && <div className="lg-actions">
                        <button aria-label="Copy nodes" title="Copy selection (Ctrl+C)" disabled={!selected.length} onClick={copy}><LogicIcon name="copy"/>Copy</button>
                        <button aria-label="Paste nodes" title="Paste here (Ctrl+V)" disabled={!clip} onClick={()=>paste(clip)}><LogicIcon name="paste"/>Paste{clip && " · "+clip.nodes.length}</button>
                        <button aria-label="Duplicate nodes" title="Duplicate selection (Ctrl+D)" disabled={!selected.length} onClick={duplicate}><LogicIcon name="duplicate"/>Duplicate</button>
                        <button aria-label="Delete nodes" title="Delete selection (Del)" disabled={!selected.length} onClick={remove}><LogicIcon name="trash"/>Delete</button>
                    </div>}
                    {selected.length>0 && <p>Shift-click cards or Shift-drag on the grid to select multiple nodes. Ctrl+A selects all.</p>}
                    {selected.length>1 && <div className="lg-trace">
                        <h3>Selected nodes</h3>
                        {selected.map(n=><button key={n.id} onClick={()=>pick([n.id])}>
                            <span style={{color:logicColor(n.kind)}}><LogicIcon name={nodeIcon(n)}/></span>{logicTitle(n)}
                        </button>)}
                    </div>}
                    {preview && <div className="lg-trace">
                        <h3>Execution path</h3>
                        {path.map((id,i)=>{
                            const ran = graph.nodes.find(n=>n.id===id);
                            return ran && <button key={i} onClick={()=>pick([id])}><small>{i+1}</small>
                                <span style={{color:logicColor(ran.kind)}}><LogicIcon name={nodeIcon(ran)}/></span>{logicTitle(ran)}</button>;
                        })}
                        <p>Tests use a nearby player and a virtual clock. Use Play to check movement and collisions.</p>
                    </div>}
                </div>
                <div className="lg-scroll lg-data" hidden={tab!=="Data"}>
                    <GameplayVariablesPanel variables={variables} onChange={next=>dispatcher.dispatchAction(new SetGameplayVariablesAction(doc,next)).success}/>
                    <BehaviorFunctionsPanel variables={variables} functions={functions} onChange={next=>dispatcher.dispatchAction(new SetBehaviorFunctionsAction(doc,next)).success}/>
                </div>
                <div className="lg-scroll" hidden={tab!=="Graph"}>
                    <h2>Graph settings</h2>
                    <p>Changes to shared graphs apply to every object using them. Choose Local copy to edit this object independently.</p>
                    <label>Source<select aria-label="Logic graph source" value={behaviorAssetId??""}
                        onChange={e=>bind(e.target.value?{...rest,behaviorAssetId:e.target.value}:{...rest,behavior:graph})}>
                        <option value="">Local copy</option>{assets.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
                    </select></label>
                    {shared?<label>Shared name<input value={shared.name} onChange={e=>{
                        const name=e.target.value;
                        if(name.trim())dispatcher.dispatchAction(new SetBehaviorAssetsAction(doc,assets.map(a=>a.id===shared.id?{...a,name}:a)));
                    }}/></label>:<button disabled={!behavior||assets.length>=128} className="lg-primary" onClick={share}>Save as reusable graph</button>}
                    {graph!==BLANK && <button onClick={()=>bind(rest)}>Remove from object</button>}
                    <h3>Canvas</h3>
                    <p>Node positions stay on this device. Save the project to keep the logic and connections.</p>
                    <p>Drag the background to pan. Scroll to zoom. Right-click a wire to disconnect it. Press F to fit the graph or Shift+F to fit the selection.</p>
                </div>
            </aside>}
        </div>
        <footer>
            <span className={isolated?"lg-warn":""}><LogicIcon name={isolated?"branch":"nodes"} size={14}/>{graph.nodes.length} nodes{isolated?" · "+isolated+" unconnected":""}</span>
            <span>{fileStatus || (shared?"Editing shared graph":"Drag to pan · Shift-drag to select · Scroll to zoom")}</span>
            {clip && <span role="status">{clip.nodes.length} {clip.nodes.length===1?"node":"nodes"} copied</span>}
            <div className="lg-space"/>
            <span>{subject.spatial3d?"3D":"2D"} · {doc.metadata.project_name}</span>
        </footer>
    </div>;
}
