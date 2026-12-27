export const css = `
.dsh-astelume{
  --ast-ink:var(--dsw-alias-label-primary,CanvasText);
  --ast-muted:var(--dsw-alias-label-secondary,color-mix(in srgb,var(--ast-ink) 76%,transparent));
  --ast-card:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1,Canvas));
  --ast-soft:var(--dsw-alias-bg-layer-2,color-mix(in srgb,var(--ast-ink) 5%,var(--ast-card)));
  --ast-line:var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2,color-mix(in srgb,var(--ast-ink) 15%,transparent)));
  --ast-control:var(--dsw-alias-border-l1,var(--ast-line));
  --ast-accent:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#3470c9));
  --ast-mint:var(--dsw-alias-state-success-primary,#118471);
  --ast-error:var(--dsw-alias-state-error-primary,#d05349);
  --ast-warn:var(--dsw-alias-state-warn-label,#b7781a);
  --ast-wash:color-mix(in srgb,var(--ast-accent) 8%,var(--ast-card));
  container:ast / inline-size;
  color:var(--ast-ink);
  font:inherit;
  font-size:14px;
  line-height:1.5;
  display:grid;
  grid-template-columns:minmax(0,1fr);
  gap:14px;
  min-width:0;
  overflow-wrap:anywhere;
}
.dsh-astelume *{box-sizing:border-box;min-width:0}
.dsh-astelume :is(h3,h4,p,figure,ul,ol,pre){margin:0}
.dsh-astelume h3{font-size:16px;font-weight:620;letter-spacing:-.015em}
.dsh-astelume h4,.dsh-astelume summary{font-size:14px;font-weight:600}
.dsh-astelume summary{cursor:pointer;padding:4px 0}
.dsh-astelume small{font-size:12px}
.dsh-astelume .ast-muted{color:var(--ast-muted);font-size:13px}
.dsh-astelume .ast-stack{display:grid;gap:10px}
.dsh-astelume .ast-divider{border-top:1px solid var(--ast-line);padding-top:16px;margin-top:4px}
.dsh-astelume .ast-stretch{flex:1 1 145px}
.dsh-astelume .ast-row,.dsh-astelume .ast-card-hdr{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dsh-astelume .ast-card-hdr{justify-content:space-between}
.dsh-astelume .ast-card{display:grid;gap:14px;padding:18px;border:1px solid var(--ast-line);border-radius:16px;background:var(--ast-card)}
.dsh-astelume .ast-account{
  background:
    radial-gradient(ellipse at 92% 0,color-mix(in srgb,#41bdb0 12%,transparent),transparent 45%),
    linear-gradient(120deg,var(--ast-wash),var(--ast-card) 40%);
  box-shadow:inset 0 1px 0 color-mix(in srgb,#74acff 18%,transparent);
}
.dsh-astelume .ast-account h3{font-size:19px}
.dsh-astelume .ast-block,.dsh-astelume fieldset{padding:12px;border-radius:12px;border:1px solid var(--ast-line);margin:0}
.dsh-astelume fieldset{display:grid;gap:10px}
.dsh-astelume legend{font-weight:600;font-size:13px;padding:0 6px}
.dsh-astelume details>.ast-stack{margin-top:12px}
.dsh-astelume .ast-advanced{display:block}
.dsh-astelume .ast-advanced>summary{font-size:16px}
.dsh-astelume .ast-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:540;color:var(--ast-muted);border:1px solid var(--ast-line);background:var(--ast-soft);font-variant-numeric:tabular-nums}
.dsh-astelume .ast-badge-ok{background:color-mix(in srgb,var(--ast-mint) 9%,var(--ast-card));border-color:color-mix(in srgb,var(--ast-mint) 40%,var(--ast-line));color:var(--ast-ink)}
.dsh-astelume .ast-badge-ok::before,.dsh-astelume .ast-dot{content:'';height:7px;width:7px;flex:none;border-radius:50%;background:var(--ast-mint)}
.dsh-astelume .ast-dot-red{background:var(--ast-error)}
.dsh-astelume .ast-dot-amber{background:var(--ast-warn)}
.dsh-astelume .ast-health{display:inline-flex;gap:5px;align-items:center;flex-wrap:wrap;font-size:12px;color:var(--ast-muted);font-variant-numeric:tabular-nums}
.dsh-astelume .ast-balance{display:flex;align-items:center;flex-wrap:wrap;gap:12px}
.dsh-astelume .ast-balance>.ast-stat{background:none;border:none;padding:2px 0;flex:1 1 150px}
.dsh-astelume .ast-balance .ast-stat-val{font-size:28px;letter-spacing:-.035em;line-height:1.2}
.dsh-astelume .ast-stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,140px),1fr));gap:8px}
.dsh-astelume .ast-stat{padding:10px 12px;border:1px solid var(--ast-line);border-radius:10px;background:var(--ast-card);display:grid;align-content:start;gap:3px;font-variant-numeric:tabular-nums}
.dsh-astelume .ast-stat-lbl,.dsh-astelume .ast-stat-sub{font-size:12px;color:var(--ast-muted)}
.dsh-astelume .ast-stat-val{font-size:18px;font-weight:620;letter-spacing:-.02em}
.dsh-astelume .ast-share{display:grid;grid-template-columns:minmax(0,1fr) minmax(48px,24%) auto;align-items:center;gap:10px;font-size:13px;font-variant-numeric:tabular-nums}
.dsh-astelume progress{width:100%;height:7px;accent-color:var(--ast-accent);border:none;overflow:hidden;border-radius:6px}
.dsh-astelume progress::-webkit-progress-bar{background:var(--ast-soft)}
.dsh-astelume progress::-webkit-progress-value{background:linear-gradient(90deg,var(--ast-accent),#4cbcb4);border-radius:6px}
.dsh-astelume .ast-chart{display:grid;gap:6px;padding:14px 10px 8px;border-radius:12px;background:linear-gradient(180deg,var(--ast-wash),transparent);font-variant-numeric:tabular-nums}
.dsh-astelume .ast-chart svg{width:100%;height:clamp(88px,18cqi,142px);display:block;overflow:visible}
.dsh-astelume .ast-gridline{stroke:var(--ast-line);vector-effect:non-scaling-stroke;stroke-dasharray:3 3}
.dsh-astelume .ast-column{cursor:crosshair}
.dsh-astelume .ast-bar{fill:color-mix(in srgb,var(--ast-accent) 76%,#38b3af)}
.dsh-astelume .ast-column:is([data-active=true],:hover) .ast-bar{fill:var(--ast-mint)}
.dsh-astelume .ast-chart figcaption{display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;min-height:20px;font-size:12px;color:var(--ast-muted)}
.dsh-astelume .ast-code-box{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--ast-line);border-radius:10px;background:var(--ast-soft)}
.dsh-astelume .ast-url{user-select:all;font-size:12px}
.dsh-astelume .ast-code{font-size:22px;letter-spacing:.1em;font-weight:600}
.dsh-astelume :is(button,select,textarea,input:not([type=range],[type=checkbox])){
  font:inherit;font-size:13px;color:inherit;background:var(--ast-card);border:1px solid var(--ast-control);
  border-radius:9px;padding:7px 11px;min-height:34px;max-width:100%;
}
.dsh-astelume button{font-weight:540;cursor:pointer;line-height:1.35}
.dsh-astelume button:hover:not(:disabled){background:var(--ast-soft);border-color:var(--ast-muted)}
.dsh-astelume button.ast-main,.dsh-astelume button[aria-pressed=true]{border-color:var(--ast-accent);color:var(--ast-ink);background:var(--ast-wash)}
.dsh-astelume button.ast-main{font-weight:620}
.dsh-astelume :disabled{opacity:.55;cursor:not-allowed}
.dsh-astelume :focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--ast-accent));outline-offset:2px}
.dsh-astelume input[type=range]{width:100%;accent-color:var(--ast-accent)}
.dsh-astelume input[type=checkbox]{appearance:auto;flex:none;accent-color:var(--ast-accent);margin:0;cursor:pointer;width:16px;height:16px}
.dsh-astelume input[role=switch]{appearance:none;position:relative;width:36px;height:21px;padding:0;border:1px solid var(--ast-muted);border-radius:12px;color:var(--ast-muted)}
.dsh-astelume input[role=switch]::before{content:'';display:block;position:absolute;top:3px;left:3px;border-radius:50%;width:13px;height:13px;background:currentColor}
.dsh-astelume input[role=switch]:checked{background:var(--ast-accent);border-color:transparent}
.dsh-astelume input[role=switch]:checked::before{left:18px;background:var(--dsw-alias-bg-layer-1,white)}
.dsh-astelume label{display:flex;gap:9px;align-items:center;flex-wrap:wrap}
.dsh-astelume .ast-field{align-items:stretch;flex-direction:column;gap:5px;font-size:13px}
.dsh-astelume .ast-control{min-height:32px;cursor:pointer;font-size:13px}
.dsh-astelume .ast-choices,.dsh-astelume .ast-chips{display:flex;gap:5px;flex-wrap:wrap}
.dsh-astelume .ast-choices button,.dsh-astelume button.ast-chip{padding:4px 10px;min-height:30px;border-radius:16px;font-size:12px}
.dsh-astelume .ast-families{display:grid;gap:4px;max-height:420px;overflow:auto;overscroll-behavior:contain;padding:1px}
.dsh-astelume .ast-family{border-top:1px solid var(--ast-line);padding:6px 2px;position:relative}
.dsh-astelume .ast-family>summary{padding:6px 148px 6px 2px}
.dsh-astelume .ast-family .ast-badge{margin-inline-start:8px}
.dsh-astelume .ast-vendor-links{position:absolute;right:2px;top:8px}
.dsh-astelume .ast-vendor-links button{min-height:28px;padding:4px 7px;font-size:12px}
.dsh-astelume .ast-list{max-height:240px;overflow:auto;display:grid;gap:4px;padding:6px;border:1px solid var(--ast-line);border-radius:10px}
.dsh-astelume .ast-family .ast-list{max-height:none;border:none;padding:0;overflow:visible}
.dsh-astelume .ast-list label{padding:6px;border-radius:7px;cursor:pointer;align-items:center;font-size:13px}
.dsh-astelume .ast-list label:hover{background:var(--ast-soft)}
.dsh-astelume .ast-flags{display:flex;gap:4px;align-items:center;flex-wrap:wrap}
.dsh-astelume .ast-flags>small{padding:1px 6px;color:var(--ast-muted);background:var(--ast-soft);border-radius:5px}
.dsh-astelume .ast-media-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,246px),1fr));gap:10px}
.dsh-astelume .ast-media{--ast-tint:#4198e7;display:grid;align-content:start;gap:10px;padding:13px;border:1px solid var(--ast-line);border-top:2px solid var(--ast-tint);border-radius:12px;background:linear-gradient(175deg,color-mix(in srgb,var(--ast-tint) 8%,var(--ast-card)),var(--ast-card) 48%)}
.dsh-astelume .ast-media[data-kind=video]{--ast-tint:#8377e6}
.dsh-astelume .ast-media[data-kind=audio]{--ast-tint:#15aca3}
.dsh-astelume .ast-media .ast-list label{flex-wrap:nowrap;align-items:flex-start}
.dsh-astelume .ast-media .ast-list input{margin-top:2px}
.dsh-astelume .ast-offer{display:grid;gap:3px}
.dsh-astelume .ast-price{font-variant-numeric:tabular-nums}
.dsh-astelume .ast-order{display:grid;gap:4px;list-style:none;padding:0}
.dsh-astelume .ast-order li{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.dsh-astelume .ast-order .ast-stretch{flex-basis:70px}
.dsh-astelume .ast-step{font:12px var(--dsw-font-mono,monospace);color:var(--ast-muted)}
.dsh-astelume .ast-order button{min-height:30px;padding:4px 9px}
.dsh-astelume :is(pre,textarea){white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--dsw-font-mono,monospace);font-size:12px;width:100%}
.dsh-astelume pre{max-height:240px;overflow:auto;padding:8px;border-radius:8px;background:var(--ast-soft)}
.dsh-astelume .ast-field textarea{min-height:170px}
.dsh-astelume code{overflow-wrap:anywhere;white-space:pre-wrap}
.dsh-astelume :is(.ast-alert,.ast-notice,.ast-low,.ast-review){border-left:3px solid var(--ast-mark);padding:10px 12px;border-radius:6px;background:color-mix(in srgb,var(--ast-mark) 8%,var(--ast-card))}
.dsh-astelume .ast-alert{--ast-mark:var(--ast-error)}
.dsh-astelume .ast-notice{--ast-mark:var(--ast-mint)}
.dsh-astelume :is(.ast-low,.ast-review){--ast-mark:var(--ast-warn)}
.dsh-astelume .ast-review ul{padding-inline-start:18px;max-height:160px;overflow:auto;font-size:12px}
.dsh-astelume .ast-table{overflow:auto;max-height:300px}
.dsh-astelume table{font-size:12px;border-collapse:collapse;width:100%}
.dsh-astelume th,.dsh-astelume td{text-align:left;padding:6px;border-bottom:1px solid var(--ast-line)}
@container ast (max-width:490px){
  .dsh-astelume .ast-usage{grid-template-columns:repeat(2,minmax(0,1fr))}
  .dsh-astelume .ast-usage .ast-stat:first-child{grid-column:1/-1;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .dsh-astelume .ast-usage .ast-stat:first-child .ast-stat-sub{margin-inline-start:auto}
  .dsh-astelume .ast-chips[role=group]{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}
  .dsh-astelume input[type=search]{flex-basis:100%}
  .dsh-astelume input[type=search]~button{flex:1 1 auto}
}
@container ast (max-width:440px){
  .dsh-astelume .ast-card{padding:12px;gap:10px}
  .dsh-astelume .ast-family>summary{padding-inline-end:2px}
  .dsh-astelume .ast-vendor-links{position:static;padding-block:4px}
  .dsh-astelume .ast-media-grid{grid-template-columns:minmax(0,1fr)}
  .dsh-astelume .ast-choices button,.dsh-astelume button.ast-chip{min-height:34px}
  .dsh-astelume .ast-flags{margin-inline-start:25px;flex-basis:100%}
  .dsh-astelume .ast-flags:empty{display:none}
  .dsh-astelume .ast-stat{padding:8px 10px}
  .dsh-astelume .ast-media{padding:10px}
}
@media (forced-colors:active){
  .dsh-astelume .ast-bar{fill:CanvasText}
  .dsh-astelume input[role=switch]{appearance:auto}
  .dsh-astelume input[role=switch]::before{display:none}
}
`;

export const pickerCss = `
.ast-picker-wrap{position:relative;display:inline-flex;align-items:center}
.ast-picker-trigger{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;max-width:260px}
.ast-picker-trigger:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.ast-picker-trigger:disabled{opacity:.5;cursor:not-allowed}
.ast-picker-txt{display:var(--dsh-composer-model-text-display,inline-flex);align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ast-picker-ico{display:var(--dsh-composer-model-icon-display,none);width:16px;height:16px}
.ast-picker-eff{opacity:.65;font-size:12px;white-space:nowrap}
.ast-picker-menu{position:fixed;z-index:9999;min-width:260px;max-width:min(360px,calc(100vw - 24px));max-height:min(420px,calc(100vh - 24px));display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border:.5px solid var(--dsw-alias-border-l1);border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.22);overflow:hidden;font:inherit;font-size:13px}
.ast-picker-hdr{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.ast-picker-back{border:none;background:transparent;color:inherit;cursor:pointer;padding:2px 6px;border-radius:6px;font:inherit;font-size:12px}
.ast-picker-back:hover{background:var(--dsw-alias-bg-layer-2)}
.ast-picker-search{width:100%;border:none;outline:none;background:transparent;color:inherit;font:inherit;font-size:13px;padding:4px 2px}
.ast-picker-body{overflow-y:auto;padding:4px;display:grid;gap:2px}
.ast-picker-grp{padding:6px 10px 3px;font-size:11px;font-weight:600;opacity:.65;text-transform:uppercase;letter-spacing:.03em}
.ast-picker-row{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;text-align:left;padding:7px 10px;border:none;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.ast-picker-row:hover,.ast-picker-row[data-hi="true"]{background:var(--dsw-alias-bg-layer-2)}
.ast-picker-row-main{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ast-picker-pill{font-size:11px;padding:1px 6px;border-radius:999px;border:.5px solid var(--dsw-alias-border-l1);opacity:.82;white-space:nowrap}
.ast-picker-empty{padding:16px 12px;text-align:center;opacity:.7;font-size:12px}
`;
