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
import { LogicLibrary, LogicIcon, logicColor, nodeIcon } from "./LogicLibrary";
import { addLogicNode, connectLogic, LogicItem, LogicPort, logicCatalog, logicPorts, logicPresets, logicTitle, logicVersion, removeLogicNode } from "./LogicModel";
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

export function LogicEditor(props:Props) {
    const {dispatcher,initialId} = props;
    const dialog = useRef<HTMLDialogElement>(null);
    const [id,setId] = useState(initialId);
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
        {owner ? <LogicWorkspace key={owner} {...props} owner={owner} objects={objects} choose={setId}/> :
            <div className="lg-no-object" onKeyDown={e=>{e.stopPropagation();if(e.key==="Escape")props.onClose();}}>
                <LogicIcon name="logic" size={40}/><h2>Give an object some logic</h2>
                <p>Start with a square, then choose an example or build your own event graph.</p>
                <div className="lg-row"><button onClick={props.onClose}>Back to scene</button>
                    <button className="lg-primary" onClick={create}><LogicIcon name="plus"/>Add a square</button></div>
                {dispatcher.canRedo() && <button onClick={()=>dispatcher.redo()}>Redo</button>}
            </div>}
    </dialog>;
}

function LogicWorkspace({dispatcher,owner,objects,choose,onClose,onSave,fileStatus,commandRef}: Props & {
    owner:string; objects:ObjectOption[]; choose:(id:string)=>void;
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
    const [selection,select] = useState("");
    const [tab,setTab] = useState<"Details"|"Data"|"Graph">("Details");
    const [error,setError] = useState("");
    const [entryId,setEntryId] = useState("");
    const [preview,test] = useState<LogicPreviewResult>();
    const [palette,setPalette] = useState(true);
    const [details,setDetails] = useState(true);
    const node = graph.nodes.find(n=>n.id===selection) ?? graph.nodes[0];
    const event = events.find(n=>n.id===entryId) ?? events[0];
    const layoutKey = JSON.stringify([doc.metadata.date,shared?"shared":"local",shared?.id ?? owner]);
    const catalog = logicCatalog(variables,functions);
    const items = catalog.map(item=> {
        if (graph.nodes.length>=BEHAVIOR_NODE_LIMIT) return {...item,disabled:"The graph has reached 64 nodes."};
        if (item.kind==="event" && events.length>=BEHAVIOR_EVENT_LIMIT) return {...item,disabled:"The graph has reached 16 events."};
        return item;
    });
    const pick = (id:string) => {
        select(id); setTab("Details"); setError("");
        if (events.some(n=>n.id===id)) setEntryId(id);
    };
    useLayoutEffect(()=>{test(undefined);setError("");},[graph,doc.gameplayVariables,doc.behaviorFunctions]);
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
        pick(next.id); return next.id;
    };
    const remove = () => {
        if (node && save(removeLogicNode(graph,node.id))) select("");
    };
    const duplicate = () => {
        if (!node) return;
        const duplicateItem:LogicItem = {kind:node.kind,title:logicTitle(node),group:"",description:"",id:node.id,
            create:id=>{
                let copy = {...node,id};
                for (const p of logicPorts(node)) copy = {...copy,[p.key]:null};
                return copy;
            }};
        canvas.current?.insert(duplicateItem);
    };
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
            switch (command) {
                case "edit.undo": history(false); break;
                case "edit.redo": history(true); break;
                case "edit.delete": remove(); break;
                case "edit.duplicate": duplicate(); break;
                case "edit.deselect": canvas.current?.cancel(); break;
                case "view.zoomIn": canvas.current?.zoom(1.2); break;
                case "view.zoomOut": canvas.current?.zoom(1/1.2); break;
                case "view.zoomReset": case "view.zoomFit": case "view.zoomSelection": canvas.current?.fit(); break;
            }
        }
    }));
    const onKey = (e:React.KeyboardEvent) => {
        e.stopPropagation();
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        if (key==="escape") {
            e.preventDefault();
            if (!canvas.current?.cancel()) onClose();
        } else if (mod && key==="s") { e.preventDefault();onSave(); }
        else if (!(e.target as HTMLElement).closest("input,textarea,select,[contenteditable]")) {
            if (mod && (key==="z" || key==="y")) history(e.shiftKey || key==="y");
            else if (mod && key==="d") duplicate();
            else if (key==="delete" || key==="backspace") remove();
            else if (!mod && key==="f") canvas.current?.fit();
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
    return <div className="lg-workspace" ref={workspace} tabIndex={-1} onKeyDown={onKey}>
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
                <button aria-label="Test event" disabled={!graph.enabled} title="Simulate an event with a nearby player" onClick={run}>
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
                    items={items} selected={node?.id??""} visited={path} onPick={pick} onAdd={add}
                    onConnect={(from,id)=>save(connectLogic(graph,from.id,from.port,id))}
                    empty={graph.nodes.length===0 && <div className="lg-intro">
                        <div className="lg-start">
                            <h1>Build your first behavior</h1>
                            <p>Choose an example or drag an event from the library.</p>
                            <div className="lg-examples">
                                {logicPresets.map(p=><button key={p.id} data-logic-preset={p.id}
                                    onClick={()=>{const next=p.create();if(save({...next,enabled:graph.enabled}))pick(next.nodes[0].id);}}>
                                    <span><LogicIcon name={p.id==="timer"?"delay":p.id==="checkpoint"?"checkpoint":p.id==="pickup"?"score":"event"}/>{p.title}</span>
                                    <small>{p.description}</small>
                                </button>)}
                            </div>
                            <button className="lg-primary" onClick={()=>canvas.current?.insert(items.find(i=>i.id==="event-start")!)}>
                                <LogicIcon name="plus"/>Start with On start
                            </button>
                        </div>
                    </div>}/>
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
                        <div className="lg-actions">
                            <button title="Duplicate selected node" onClick={duplicate}><LogicIcon name="duplicate"/>Duplicate</button>
                            <button title="Delete selected node" onClick={remove}><LogicIcon name="trash"/>Delete</button>
                        </div>
                    </> : <><h2>Connect your logic</h2>
                        <p>Start with an event. Drag a wire from its output to another node, or release it on the grid to choose what happens next.</p>
                        <p>Use the Data tab for variables and functions. Share a behavior across objects from the Graph tab.</p></>}
                    {preview && <div className="lg-trace">
                        <h3>Execution path</h3>
                        {path.map((id,i)=>{
                            const ran = graph.nodes.find(n=>n.id===id);
                            return ran && <button key={i} onClick={()=>pick(id)}><small>{i+1}</small>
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
                    <p>Drag the background to pan. Scroll to zoom. Right-click a wire to disconnect it. Press F to fit the graph.</p>
                </div>
            </aside>}
        </div>
        <footer>
            <span className={isolated?"lg-warn":""}><LogicIcon name={isolated?"branch":"nodes"} size={14}/>{graph.nodes.length} nodes{isolated?" · "+isolated+" unconnected":""}</span>
            <span>{fileStatus || (shared?"Editing shared graph":"Drag to pan · Scroll to zoom · Right-click to add")}</span>
            <div className="lg-space"/>
            <span>{subject.spatial3d?"3D":"2D"} · {doc.metadata.project_name}</span>
        </footer>
    </div>;
}
