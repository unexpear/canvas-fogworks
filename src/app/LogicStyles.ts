/** @module LogicStyles @description Styles scoped to the visual scripting window and its canvas. */
export const logicStyles = `
.lg-editor {
    --bg:#10121b; --side:#171a26; --line:#2b3041; --ink:#edf0fa; --muted:#a6aec4; --accent:#b6a0ff;
    margin:0; inset:0; padding:0; border:none; background:var(--bg); color:var(--ink);
    width:100vw; height:100vh; max-width:none; max-height:none; overflow:hidden;
    font:13px/1.45 system-ui,sans-serif; color-scheme:dark; outline:none; position:fixed; z-index:10000;
}
.lg-editor * { box-sizing:border-box; scrollbar-width:thin; scrollbar-color:#363c50 transparent }
.lg-editor :is(h1,h2,h3,p) { margin:0 }
.lg-editor h2 { font-size:14px; font-weight:620 }
.lg-editor h3,.lg-list summary { color:#949fbc; font-size:10.5px; text-transform:uppercase; letter-spacing:1.3px; font-weight:680 }
.lg-editor p { color:var(--muted); font-size:12px; margin:9px 0 16px; line-height:1.6 }
.lg-editor svg { flex-shrink:0; display:block }
.lg-editor :is(button,select,input) { font:inherit; color:inherit; border-radius:6px; min-width:0 }
.lg-editor :is(button,select,summary,input[type=checkbox]) { cursor:pointer }
.lg-editor button { border:1px solid transparent; display:inline-flex; align-items:center; justify-content:center; gap:7px;
    color:#c7cde1; padding:6px 8px; white-space:nowrap; background:none; min-height:30px }
.lg-editor button:enabled:hover { background-color:#ffffff0c; color:white }
.lg-editor button:disabled { opacity:.42; cursor:default }
.lg-editor :focus-visible { outline:2px solid var(--accent); outline-offset:1px }
.lg-editor :where(select,input:not([type=checkbox])) { background:#10131e; border:1px solid #33394c; padding:7px; max-width:100%; width:100% }
.lg-editor input::placeholder { color:#8e97af }
.lg-editor input[type=checkbox] { accent-color:#a590fa }
.lg-editor fieldset { border:1px solid var(--line); padding:10px; min-width:0 }
.lg-editor legend { padding:0 4px; font-weight:600 }
.lg-editor select { padding-right:20px }
.lg-workspace:focus-visible { outline:none }
.lg-workspace { display:flex; flex-direction:column; height:100% }
.lg-top,.lg-editor footer,.lg-canvas-title,.lg-feedback,.lg-actions,.lg-tabs,.lg-row,.lg-group,.lg-test,.lg-enable,.lg-float,.lg-pending {
    display:flex; align-items:center; gap:8px
}
.lg-top { padding:0 18px; min-height:60px; background:#1b1e2c; border-bottom:1px solid #333749 }
.lg-brand { display:flex; align-items:center; gap:10px; margin-right:10px; font-weight:660; font-size:18px; letter-spacing:-.5px }
.lg-brand span,.lg-no-object>svg { padding:6px; border-radius:8px; color:#d9cfff; background:#44396f }
.lg-top .lg-object { flex:0 1 auto; width:clamp(118px,18vw,278px); font-weight:560; background-color:#252a3c; border-color:#383f55 }
.lg-group { border-inline:1px solid #363b50; padding-inline:8px; gap:0 }
.lg-space { flex:1 }
.lg-test { gap:0; flex-shrink:0 }
.lg-test select { width:auto; max-width:175px; height:34px; padding:4px 18px 4px 8px; border-radius:6px 0 0 6px }
.lg-test button { background:#66dbb1; font-weight:650; color:#102922; padding:6px 13px; height:34px; border-radius:0 6px 6px 0 }
.lg-test button:enabled:hover { color:#0a231a; background:#93efcd }
.lg-top .lg-done,.lg-editor .lg-primary { color:#fff; background:#7453d4; padding:7px 14px; font-weight:600 }
.lg-top .lg-done:enabled:hover,.lg-editor .lg-primary:enabled:hover { background:#8867e4 }
.lg-main { display:flex; flex:1; min-height:0 }
.lg-left,.lg-right { display:flex; flex-direction:column; background:var(--side); flex:none; overflow:hidden }
.lg-left { width:clamp(190px,16vw,255px); border-right:1px solid var(--line) }
.lg-right { width:clamp(238px,19vw,320px); border-left:1px solid var(--line) }
.lg-row { justify-content:space-between }
.lg-left>.lg-row,.lg-popup>.lg-row { padding:9px 10px 7px 16px }
.lg-search { display:flex; align-items:center; background:#10131e; border:1px solid #32394f; border-radius:7px; color:#929bb4; margin:0 12px 6px; padding-left:10px }
.lg-search:focus-within { border-color:var(--accent) }
.lg-editor .lg-search input:not([type=checkbox]) { border:0; outline:none; color:white; padding:7px; font-size:12px; background:none }
.lg-list,.lg-scroll { min-height:0; overflow:auto; padding:0 9px 14px; overscroll-behavior:contain }
.lg-list summary { padding:14px 6px 6px; user-select:none }
.lg-list summary::marker { color:#707b96 }
.lg-list button,.lg-trace button { width:100%; justify-content:flex-start; gap:10px; text-align:left; padding:5px 8px; font-size:12.5px; color:#d1d8eb }
.lg-list button>svg { margin-left:auto; opacity:0 }
.lg-list button:hover>svg { opacity:1 }
.lg-list button:enabled:active { cursor:grabbing }
.lg-center { display:flex; flex-direction:column; min-width:0; flex:1 }
.lg-canvas-title { padding:0 16px; height:47px; flex-shrink:0; border-bottom:1px solid var(--line); color:var(--muted); font-size:12px; background:#141722 }
.lg-canvas-title strong { font-weight:550; color:#e4e8f5 }
.lg-canvas-title .lg-badge { color:#cabafa; background:#27223b; overflow:hidden; text-overflow:ellipsis; max-width:40% }
.lg-stage { flex:1; min-height:0; overflow:hidden; position:relative; background:radial-gradient(ellipse at center,#171b2a,#0f121d) }
.lg-canvas { position:absolute; inset:0; overflow:hidden; background-image:radial-gradient(#454e696e 1px,transparent 1.3px); cursor:grab; user-select:none; outline:none!important; touch-action:none }
.lg-canvas:active { cursor:grabbing }
.lg-marquee { position:absolute; pointer-events:none; background:#a98bfe24; border:1px solid var(--accent); border-radius:3px; z-index:3 }
.lg-world,.lg-wires { position:absolute; top:0; left:0; transform-origin:0 0; overflow:visible; fill:none; pointer-events:none }
.lg-wire-hit { pointer-events:stroke; cursor:pointer }
.lg-wire-hit:hover { stroke:#b7abff44 }
.lg-card { pointer-events:auto; position:absolute; background:#1e2332; border-radius:11px; cursor:grab;
    box-shadow:0 0 0 1px #485169,0 8px 18px #080c185e; }
.lg-card:hover { box-shadow:0 0 0 1.5px var(--node),0 8px 18px #080c185e }
.lg-card.chosen { box-shadow:0 0 0 2px var(--accent),0 0 0 5px #a98bfe22,0 9px 20px #05071370; z-index:2 }
.lg-card.visited { box-shadow:0 0 0 1.5px #61d5aa,0 0 20px #3beab31c }
.lg-card.chosen.visited { box-shadow:0 0 0 2px #68e2b4,0 0 0 6px #68e2b41f }
.lg-card .lg-caption { width:100%; justify-content:flex-start; background:color-mix(in srgb,var(--node) 17%,#1c2130);
    color:white; border-radius:11px 11px 0 0; padding:10px 12px; gap:9px; font-weight:650; font-size:13.5px; height:39px; cursor:grab }
.lg-caption>svg { color:var(--node) }
.lg-caption>svg:nth-child(2) { margin-left:auto; color:#6ce4b5 }
.lg-value { font:12.5px ui-monospace,monospace; position:absolute; top:72px; transform:translateY(-50%);
    left:16px; max-width:117px; color:#d8deef; text-overflow:ellipsis; overflow:hidden; white-space:nowrap }
.lg-card .lg-pin { min-height:0; height:26px; position:absolute; transform:translateY(-50%); border:none;
    font-size:11px; padding:0 5px; gap:6px; cursor:crosshair; z-index:2 }
.lg-pin.input { left:-11px }
.lg-pin.output { right:-11px }
.lg-pin:after { content:""; width:12px; height:12px; border-radius:50%; border:2px solid currentColor; background:#202636; box-sizing:border-box }
.lg-pin:is(.linked,.input):after { background:currentColor; box-shadow:inset 0 0 0 2px #202636 }
.lg-pin:is(:hover,.ready):after { background:#c4b0ff; border-color:#dccfff; box-shadow:0 0 0 5px #ab96ff47 }
.lg-float,.lg-pending,.lg-popup { position:absolute; z-index:4; background:#1c2030; border:1px solid #353c50; border-radius:8px; box-shadow:0 6px 20px #06081740; font-size:12px; padding:3px; gap:1px }
.lg-arrange { right:14px; top:14px }
.lg-zoom { bottom:14px; left:14px; font-variant-numeric:tabular-nums }
.lg-pending { top:14px; left:14px; color:#ccbaff; padding-left:12px; z-index:5 }
.lg-popup { z-index:6; display:flex; flex-direction:column; width:240px; max-width:100%; height:344px; max-height:100% }
.lg-intro,.lg-no-object { display:flex; align-items:center; justify-content:center; padding:24px; height:100%; position:relative; overflow:auto; pointer-events:none }
.lg-no-object { flex-direction:column; pointer-events:auto }
.lg-start { margin:auto; pointer-events:auto; text-align:center; max-width:525px }
.lg-start h1 { font-size:clamp(20px,1.8vw,28px); letter-spacing:-.7px }
.lg-start p { font-size:13px }
.lg-examples { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin:24px 0 }
.lg-examples button { background:#1c2131; border:1px solid #363e55; border-radius:10px; padding:16px; flex-direction:column; align-items:start;
    justify-content:start; text-align:left; gap:7px; white-space:normal }
.lg-examples button:enabled:hover { background:#24283e; border-color:var(--accent) }
.lg-examples span { display:flex; gap:9px; align-items:center; font-weight:620; color:white }
.lg-examples svg { color:var(--accent) }
.lg-examples small { color:var(--muted); font-size:12px }
.lg-tabs { height:47px; padding:0 8px; gap:0; border-bottom:1px solid var(--line) }
.lg-tabs button { height:100%; font-size:12px; border-radius:0 }
.lg-tabs button:last-child { margin-left:auto }
.lg-tabs button[aria-pressed=true] { color:var(--accent); border-bottom:2px solid currentColor }
.lg-scroll { padding:18px 16px; flex:1; overflow-wrap:anywhere }
.lg-scroll label { display:block; font-size:12px; margin:0 0 15px; color:#b2bbd4 }
.lg-scroll :is(select,input) { margin-top:5px; font-size:13px; color:#e7ecf7; display:block }
.lg-scroll h3 { margin-top:24px }
.lg-node-title { display:flex; align-items:center; gap:8px; font-size:15px; font-weight:650 }
.lg-actions { display:grid; grid-template-columns:1fr 1fr; gap:6px; padding-top:14px; border-top:1px solid var(--line) }
.lg-actions button { padding:6px 3px; gap:5px }
.lg-actions button,.lg-scroll>button:not(.lg-primary),.lg-data button { font-size:12px; background:#252b3c; border:1px solid #363d51; white-space:normal }
.lg-actions button:last-child { color:#fd9b9f }
.lg-scroll>button { margin-top:10px }
.lg-trace h3 { margin-bottom:8px }
.lg-trace button small { color:var(--muted); min-width:16px }
.lg-trace span { display:inline-block }
.lg-trace p { font-size:11.5px }
.lg-feedback { background:#182f30; padding:10px 16px; color:#81dfb9; min-height:54px; font-size:13px; overflow-wrap:anywhere; max-height:30%; overflow:auto }
.lg-run { white-space:nowrap; background:#245047; color:#9bf5ce; font-size:11px; font-weight:650; padding:3px 8px; border-radius:5px }
.lg-feedback.error { background:#3c242b; color:#ffc1c5 }
.lg-editor footer { height:30px; flex-shrink:0; background:#181b28; font-size:11px; padding:0 16px; gap:20px; color:var(--muted); border-top:1px solid var(--line) }
.lg-editor footer span { display:flex; align-items:center; gap:6px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.lg-editor .lg-warn { color:#f4b966 }
@media(max-width:1020px){
    .lg-top { gap:5px; padding:0 8px }
    .lg-top button span,.lg-editor footer span:last-child { display:none }
    .lg-left { width:174px }
    .lg-test select { max-width:128px }
    .lg-right { width:220px }
    .lg-tabs button,.lg-actions button { padding:5px }
    .lg-start { padding:0 4px }
    .lg-examples { gap:7px }
    .lg-examples button { padding:10px }
}
@media(max-width:760px){
    .lg-top { flex-wrap:wrap; padding:5px }
    .lg-examples { grid-template-columns:1fr }
    .lg-brand { font-size:14px; gap:4px; margin:0 }
    .lg-tabs button { font-size:11px }
}
`;
