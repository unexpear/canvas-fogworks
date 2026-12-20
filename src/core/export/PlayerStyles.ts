/** @module PlayerStyles @description Common adaptive layout for the standalone game viewport, tools and input overlays. */
export const playerStyles = `
body{margin:0;background:#141923;color:#e6eeff;font:14px/1.4 system-ui,sans-serif;
    display:flex;flex-direction:column;height:100vh;height:100dvh}
header{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 10px}
header button{border-radius:6px;border:1px solid #465675;background:#283449;color:inherit;
    font:inherit;padding:6px 10px;cursor:pointer}
header button:hover{background:#364863}
header button:disabled{opacity:.55;cursor:default}
#start{background:#8ae6d5;border-color:#8ae6d5;color:#111e2a;font-weight:600}
body>p{padding:0 12px;margin:2px 0;overflow-wrap:anywhere}
#status,#progress-note,#input-summary{color:#b6c6e1;font-size:12px}
#status[data-state=error],#diagnostics{color:#f3d48a}
#viewport{position:relative;flex:1;min-height:170px;overflow:hidden;background:#0e131c}
#viewport canvas,#touch-layer{display:block;position:absolute;inset:0;width:100%;height:100%}
#text,#touch-layer{pointer-events:none}
#input-settings-panel{position:fixed;z-index:5;top:12px;right:12px;max-height:calc(100% - 24px);overflow:auto}
@media(max-width:700px),(max-height:500px){
    header{font-size:12px;gap:4px;padding:4px 6px}
    header button{padding:6px}
    header strong,#input-summary{display:none}
}
`;
