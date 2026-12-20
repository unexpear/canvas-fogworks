/** @module LogicCanvas @description Movable behavior nodes, execution wires, canvas navigation and device-local positions. */
import React, { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { BehaviorGraph } from "../core/document/BehaviorGraph";
import { fitLogic, freeLogicPosition, layoutLogic, logicWire, LogicPoint, LogicView, NODE_HEIGHT, NODE_WIDTH, placeLogicGroup, zoomLogic } from "./LogicLayout";
import { LogicIcon, LogicLibrary, logicColor, nodeIcon, LOGIC_MIME } from "./LogicLibrary";
import { LogicItem, LogicPort, logicPorts, logicSummary, logicTitle } from "./LogicModel";

type Positions = Map<string, LogicPoint>;
type From = { id:string; port:LogicPort };
type Drag =
    | { type:"pan"; start:LogicPoint; base:LogicView; deselect:boolean }
    | { type:"box"; start:LogicPoint }
    | { type:"move"; start:LogicPoint; base:Positions; ids:readonly string[]; id:string }
    | { type:"wire"; start:LogicPoint; from:From };
const PIN_Y = 72;
const pinY = (index:number, count:number) => count === 1 ? PIN_Y : 58 + index * 28;
const wireColor = (port:LogicPort) => port === "onTrue" ? "#5bddae" : port === "onFalse" ? "#ffa482" : "#9eaff0";
const STORAGE = "fogworks.logic.layout.v1";
type Stored = { key: string; points: [string,LogicPoint][] };

// Positions belong to the editor. A layout edit must never invalidate a game save or mark a project dirty.
function layouts(): Stored[] {
    try {
        const value = JSON.parse(localStorage.getItem(STORAGE) ?? "[]");
        return Array.isArray(value) ? value.filter(v => typeof v?.key === "string" && Array.isArray(v.points)).slice(0,64) : [];
    } catch { return []; }
}
function restoreLayout(key:string, graph:BehaviorGraph) {
    const positions = layoutLogic(graph);
    const stored = layouts().find(v => v.key === key);
    if (stored) for (const pair of stored.points.slice(0,64)) {
        if (!Array.isArray(pair)) continue;
        const [id,p] = pair;
        if (positions.has(id) && p && Number.isFinite(p.x) && Number.isFinite(p.y)
            && Math.abs(p.x) < 1e6 && Math.abs(p.y) < 1e6) positions.set(id, {x:p.x,y:p.y});
    }
    return positions;
}
function remember(key:string, positions:Positions) {
    try {
        const rest = layouts().filter(v => v.key !== key).slice(0,63);
        localStorage.setItem(STORAGE, JSON.stringify([{key,points:[...positions]},...rest]));
    } catch { /* The editor also works with storage disabled. */ }
}

export interface LogicCanvasHandle {
    insert(item:LogicItem):void;
    capture():Positions;
    place(group:Positions):void;
    cancel():boolean;
    fit():void;
    fitSelection():void;
    resetZoom():void;
    zoom(factor:number):void;
}
interface Props {
    graph: BehaviorGraph;
    layoutKey: string;
    selected: readonly string[];
    visited: readonly string[];
    items: LogicItem[];
    onPick(ids:string[]):void;
    onConnect(from:From, target:string|null):void;
    onAdd(item:LogicItem, from?:From):string|null;
    empty?:React.ReactNode;
}

export const LogicCanvas = forwardRef<LogicCanvasHandle,Props>(function LogicCanvas(
    {graph, layoutKey, selected, visited, items, onPick, onConnect, onAdd, empty}, ref) {
    const root = useRef<HTMLDivElement>(null);
    const [positions, setPositions] = useState(() => restoreLayout(layoutKey,graph));
    const [view,setView] = useState<LogicView>({x:0,y:0,zoom:1});
    const [from,setFrom] = useState<From|null>(null);
    const [pointer,setPointer] = useState<LogicPoint|null>(null);
    const [menu,setMenu] = useState<LogicPoint|null>(null);
    const [box,setBox] = useState<{left:number;top:number;width:number;height:number;ids:string[]}>();
    const drag = useRef<Drag|null>(null);
    const manualView = useRef(false);
    const coord = (e:{clientX:number;clientY:number}) => {
        const b = root.current!.getBoundingClientRect();
        return {x:e.clientX-b.left,y:e.clientY-b.top};
    };
    const world = (p:LogicPoint) => ({x:(p.x-view.x)/view.zoom, y:(p.y-view.y)/view.zoom});
    const center = () => ({x:root.current!.clientWidth/2,y:root.current!.clientHeight/2});
    const fit = (next:Positions) => {
        manualView.current = false;
        setView(fitLogic(next,root.current!.clientWidth,root.current!.clientHeight));
    };
    const zoom = (factor:number) => {
        manualView.current = true;
        setView(z => zoomLogic(z,center(),z.zoom * factor));
    };
    const clear = () => { drag.current = null; setFrom(null); setPointer(null); setMenu(null); setBox(undefined); };
    const cancel = () => {
        const d = drag.current;
        if (d?.type === "move") setPositions(d.base);
        if (d?.type === "pan") setView(d.base);
        clear();
        return !!(d || from || menu);
    };
    const arrange = () => {
        const next = layoutLogic(graph);
        setPositions(next); remember(layoutKey,next); fit(next); clear();
    };
    const positionsRef = useRef(positions);
    const removed = useRef(new Map<string,LogicPoint>());
    positionsRef.current = positions;
    useLayoutEffect(() => {
        fit(positionsRef.current);
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() => {
            if (!manualView.current) fit(positionsRef.current);
        });
        observer.observe(root.current!);
        return () => observer.disconnect();
    }, []);
    // Reconcile document undo, redo, deletion and recipe creation without resetting manual positions.
    useLayoutEffect(() => {
        clear();
        const prior = positionsRef.current;
        if (prior.size === graph.nodes.length && graph.nodes.every(n=>prior.has(n.id))) return;
        const next = new Map<string,LogicPoint>();
        for (const n of graph.nodes) if (prior.has(n.id)) next.set(n.id,prior.get(n.id)!);
        // Keep the most recent deleted or undone layout so redo restores a pasted group intact.
        if (next.size < prior.size) removed.current = new Map([...prior].filter(([id])=>!next.has(id)));
        for (const n of graph.nodes) {
            const point = removed.current.get(n.id);
            if (point && !next.has(n.id)) next.set(n.id,point);
        }
        const automatic = layoutLogic(graph);
        for (const [id,p] of automatic) if (!next.has(id)) next.set(id,freeLogicPosition(next,p));
        setPositions(next);
        if (next.size > prior.size) fit(next);
    }, [graph]);
    const insert = (item:LogicItem, at?:LogicPoint) => {
        if (item.disabled) return;
        const source = item.kind === "event" ? null : from;
        const id = onAdd(item,source ?? undefined);
        if (!id) return;
        const origin = positions.get(source?.id ?? selected[0]);
        const pos = world(at ?? center());
        const desired = !at && origin ? {x:origin.x+NODE_WIDTH+56,y:origin.y}
            : {x:pos.x-NODE_WIDTH/2,y:pos.y-NODE_HEIGHT/2};
        const point = freeLogicPosition(positions,desired);
        const next = new Map(positions).set(id,point);
        setPositions(next); remember(layoutKey,next); clear();
        const left = point.x*view.zoom+view.x, top = point.y*view.zoom+view.y;
        if (left<12 || top<12 || left+NODE_WIDTH*view.zoom>center().x*2-12
            || top+NODE_HEIGHT*view.zoom>center().y*2-12) fit(next);
    };
    const capture = () => new Map([...positions].filter(([id])=>selected.includes(id)));
    const fitSelection = () => {
        const group = capture();
        fit(group.size ? group : positions);
        manualView.current = group.size>0 && group.size<positions.size;
    };
    useImperativeHandle(ref, () => ({
        insert,cancel,fit:()=>fit(positions),fitSelection,zoom,resetZoom:()=>zoom(1/view.zoom),capture,
        place(group) {
            const next = placeLogicGroup(positions,group);
            setPositions(next); remember(layoutKey,next); fit(next); clear();
        }
    }));

    const connect = (pin:From,target:string|null) => { clear(); onConnect(pin,target); };
    const begin = (e:React.PointerEvent, gesture:Drag) => {
        e.preventDefault();
        root.current!.focus({preventScroll:true});
        root.current!.setPointerCapture?.(e.pointerId);
        drag.current = gesture;
    };
    const toggle = (id:string) => onPick(selected.includes(id) ? selected.filter(s=>s!==id) : [...selected,id]);
    const moved = (d: Extract<Drag,{type:"move"}>, at:LogicPoint) => {
        const next = new Map(d.base);
        for (const id of d.ids) {
            const p = d.base.get(id)!;
            next.set(id,{x:p.x+(at.x-d.start.x)/view.zoom,y:p.y+(at.y-d.start.y)/view.zoom});
        }
        return next;
    };
    const marquee = (start:LogicPoint,end:LogicPoint) => {
        const left = Math.min(start.x,end.x), top = Math.min(start.y,end.y);
        const width = Math.abs(end.x-start.x), height = Math.abs(end.y-start.y);
        const min = world({x:left,y:top}), max = world({x:left+width,y:top+height});
        const ids = [...positions].filter(([,p])=>p.x+NODE_WIDTH>=min.x && p.x<=max.x
            && p.y+NODE_HEIGHT>=min.y && p.y<=max.y).map(([id])=>id);
        return {left,top,width,height,ids};
    };
    const move = (e:React.PointerEvent) => {
        const point = coord(e), d = drag.current;
        if (from && !menu) setPointer(world(point));
        if (!d || d.type === "wire") return;
        const dx = point.x-d.start.x, dy = point.y-d.start.y;
        if (d.type === "pan") {
            manualView.current = true;
            setView({...d.base,x:d.base.x+dx,y:d.base.y+dy});
        }
        else if (d.type === "box") setBox(marquee(d.start,point));
        else setPositions(moved(d,point));
    };
    const finish = (e:React.PointerEvent) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        const p = coord(e);
        const clicked = Math.hypot(p.x-d.start.x,p.y-d.start.y)<4;
        if (d.type === "box") { setBox(undefined); onPick(marquee(d.start,p).ids); }
        if (d.type === "pan" && clicked && d.deselect) onPick([]);
        if (d.type === "move") {
            if (clicked && d.ids.length>1) { setPositions(d.base); onPick([d.id]); return; }
            const next = moved(d,p);
            setPositions(next);
            remember(layoutKey,next);
        }
        if (d.type !== "wire" || clicked) return;
        const hit = document.elementFromPoint?.(e.clientX,e.clientY) ?? e.target as Element;
        const dest = hit.closest<HTMLElement>("[data-logic-node]");
        if (dest) connect(d.from,dest.dataset.logicNode!);
        else if (root.current!.contains(hit)) { setMenu(p); setPointer(world(p)); }
        else clear();
    };
    const activeNodes = new Set(visited);
    const pins = graph.nodes.flatMap(n => {
        const point = positions.get(n.id);
        if (!point) return [];
        const ports = logicPorts(n);
        return ports.map((port,i)=>({
            id:n.id, ...port, start:{ x:point.x+NODE_WIDTH, y:point.y+pinY(i,ports.length) }
        }));
    });
    const transform = "translate("+view.x+"px,"+view.y+"px) scale("+view.zoom+")";
    const preview = from && pins.find(p=>p.id===from.id && p.key===from.port);
    const step = 22*view.zoom;
    const dots = step<8 ? step*Math.ceil(8/step) : step;
    return <div className="lg-stage"
        onDragOver={e=>{if(e.dataTransfer.types.includes(LOGIC_MIME)){e.preventDefault(); e.dataTransfer.dropEffect="copy";}}}
        onDrop={e=>{
            e.preventDefault();
            const item=items.find(i=>i.id===e.dataTransfer.getData(LOGIC_MIME));
            if(item) insert(item,coord(e));
        }}>
        <div className="lg-canvas" data-logic-canvas="" ref={root} tabIndex={0} role="group" aria-label="Visual scripting canvas"
            style={{backgroundSize: dots+"px "+dots+"px",backgroundPosition:view.x+"px "+view.y+"px"}}
            onWheel={e => {
                const at = coord(e);
                manualView.current = true;
                setView(z=>zoomLogic(z,at,z.zoom*Math.exp(-Math.sign(e.deltaY)*0.12)));
            }}
            onPointerDown={e => {
                if (e.button !== 0 && e.button !== 1) return;
                clear();
                if (e.button===0 && e.shiftKey) begin(e,{type:"box",start:coord(e)});
                else begin(e,{type:"pan",start:coord(e),base:view,deselect:e.button===0 && !from && !menu});
            }}
            onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel}
            onContextMenu={e=>{e.preventDefault();setMenu(coord(e));setPointer(world(coord(e)));}}
            onDoubleClick={e=>{if(e.target===root.current) setMenu(coord(e));}}>
            <div className="lg-world" style={{transform}}>
                <svg width="1" height="1" className="lg-wires" aria-label="Logic connections">
                    {pins.map(p=>{
                        const target = p.target && positions.get(p.target);
                        if (!target) return null;
                        const path = logicWire(p.start, {x:target.x,y:target.y+PIN_Y});
                        const lit = visited.some((id,i)=>id===p.id && visited[i+1]===p.target);
                        return <g key={p.id+"/"+p.key}>
                            <path d={path} stroke="#090e18" strokeWidth="6"/>
                            <path d={path} stroke={lit?"#6ce4b5":wireColor(p.key)} strokeWidth={lit?3.5:2.5}/>
                            <path d={path} className="lg-wire-hit" data-wire={p.id+"."+p.key} stroke="transparent" strokeWidth="14"
                                onPointerDown={e=>e.stopPropagation()}
                                onClick={()=>onPick([p.id])}
                                onContextMenu={e=>{e.preventDefault();e.stopPropagation();connect({id:p.id,port:p.key},null);}}>
                                <title>Right-click to disconnect</title>
                            </path>
                        </g>;
                    })}
                    {preview && pointer && <path d={logicWire(preview.start,pointer)} stroke="#d4c3ff" strokeWidth="3" strokeDasharray="6 4"/>}
                </svg>
                {graph.nodes.map(n=>{
                    const p = positions.get(n.id);
                    if (!p) return null;
                    const ports = logicPorts(n), chosen = (box?.ids??selected).includes(n.id);
                    const accept = (e:React.MouseEvent) => {
                        if(from)connect(from,n.id);
                        else if(e.shiftKey || e.ctrlKey || e.metaKey) toggle(n.id);
                        else onPick([n.id]);
                    };
                    const summary = logicSummary(n);
                    return <div key={n.id} data-logic-node={n.id}
                        className={"lg-card"+(chosen?" chosen":"")+(activeNodes.has(n.id)?" visited":"")}
                        style={{left:p.x,top:p.y,width:NODE_WIDTH,height:NODE_HEIGHT,"--node":logicColor(n.kind)} as React.CSSProperties}
                        onContextMenu={e=>{e.preventDefault();e.stopPropagation();onPick([n.id]);}}
                        onPointerDown={e=>{
                            if(e.button!==0)return;
                            e.stopPropagation();
                            if(from){accept(e);return;}
                            if(e.shiftKey || e.ctrlKey || e.metaKey) {
                                e.preventDefault(); root.current!.focus({preventScroll:true}); toggle(n.id); return;
                            }
                            if(!chosen) onPick([n.id]);
                            begin(e,{type:"move",id:n.id,start:coord(e),base:positions,ids:chosen?selected:[n.id]});
                        }}>
                        <button className="lg-caption" aria-pressed={chosen} aria-label={"Select "+logicTitle(n)+" "+n.id}
                            title="Shift-click to add to or remove from the selection"
                            onClick={e=>{if(e.detail===0)accept(e);}}>
                            <LogicIcon name={nodeIcon(n)} size={18}/>{logicTitle(n)}
                            {activeNodes.has(n.id) && <LogicIcon name="check" size={14}/>}
                        </button>
                        <span className="lg-value" title={summary}>{summary}</span>
                        {n.kind!=="event" && <button className={"lg-pin input"+(from?" ready":"")} style={{top:PIN_Y}}
                            aria-label={"Connect to "+n.id} data-input={n.id} title="Connect an output here"
                            onPointerDown={e=>e.stopPropagation()} onClick={accept}/>}
                        {ports.map((port,i)=>{
                            const pin = {id:n.id,port:port.key};
                            const armed = from?.id===n.id && from.port===port.key;
                            return <button key={port.key} data-output={n.id+"."+port.key}
                                aria-label={n.id+" "+port.label+" output"} aria-pressed={armed}
                                title={port.target ? "Drag to rewire · Right-click to disconnect" : "Connect to another node or drop on the grid"}
                                className={"lg-pin output"+(port.target?" linked":"")+(armed?" ready":"")}
                                style={{top:pinY(i,ports.length),color:wireColor(port.key)}}
                                onContextMenu={e=>{e.preventDefault();e.stopPropagation();if(port.target)connect(pin,null);}}
                                onPointerDown={e=>{
                                    e.stopPropagation();if(e.button!==0)return;
                                    if(e.altKey){connect(pin,null);return;}
                                    if(armed){clear();return;}
                                    onPick([n.id]);setFrom(pin);setPointer(world(coord(e)));
                                    begin(e,{type:"wire",from:pin,start:coord(e)});
                                }}
                                onClick={e=>{if(e.detail===0){if(armed)clear();else{onPick([n.id]);setFrom(pin);}}}}>
                                {port.label}
                            </button>;
                        })}
                    </div>;
                })}
            </div>
            {box && <div className="lg-marquee" style={{left:box.left,top:box.top,width:box.width,height:box.height}}/>}
        </div>
        {empty}
        {positions.size>0 && <>
            <div className="lg-float lg-arrange">
                <button onClick={arrange} title="Arrange nodes from left to right"><LogicIcon name="arrange"/>Arrange</button>
                <button onClick={()=>fit(positions)} title="Fit graph (F)"><LogicIcon name="fit"/>Fit</button>
            </div>
            <div className="lg-float lg-zoom">
                <button aria-label="Zoom out" onClick={()=>zoom(1/1.2)}><LogicIcon name="minus"/></button>
                <button title="Reset zoom" onClick={()=>zoom(1/view.zoom)}>{Math.round(view.zoom*100)}%</button>
                <button aria-label="Zoom in" onClick={()=>zoom(1.2)}><LogicIcon name="plus"/></button>
            </div>
            {from && !menu && <div className="lg-pending">Choose an input or add a node <button title="Cancel wire" onClick={clear}><LogicIcon name="close"/></button></div>}
        </>}
        {menu && <div className="lg-popup" style={{left:Math.max(4,Math.min(menu.x,center().x*2-246)),top:Math.max(4,Math.min(menu.y,center().y*2-350))}}>
            <div className="lg-row"><strong>{from?"Connect new node":"Add node"}</strong><button aria-label="Close node menu" onClick={clear}><LogicIcon name="close"/></button></div>
            <LogicLibrary popup items={items.filter(i=>!from || i.kind!=="event")} onPick={i=>insert(i,menu)}/>
        </div>}
    </div>;
});
