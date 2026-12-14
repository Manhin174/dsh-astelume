export const css = `
.dsh-astelume{color:var(--dsw-alias-label-primary);font:inherit;line-height:1.55;display:grid;gap:14px;min-width:0}
.dsh-astelume *{box-sizing:border-box;min-width:0}
.dsh-astelume{overflow-wrap:anywhere}
.dsh-astelume .ast-stack{display:grid;gap:10px}
.dsh-astelume .ast-divider{border-top:1px solid var(--dsw-alias-border-l2);padding-top:12px}
.dsh-astelume summary{cursor:pointer;font-size:13px;font-weight:600}
.dsh-astelume details>.ast-stack{margin-top:10px}
.dsh-astelume .ast-main{font-weight:600;border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dsh-astelume .ast-choices{display:flex;flex-wrap:wrap;gap:4px}
.dsh-astelume .ast-choices button{padding:3px 10px;font-size:13px}
.dsh-astelume button[aria-pressed=true]{color:var(--dsw-alias-brand-primary);border-color:currentColor;background:var(--dsw-alias-bg-layer-2)}
.dsh-astelume .ast-stretch{flex:1 1 160px}
.dsh-astelume .ast-stat-val,.dsh-astelume .ast-share{font-variant-numeric:tabular-nums}
.dsh-astelume .ast-share{display:grid;grid-template-columns:minmax(0,1fr) minmax(48px,24%) auto;align-items:center;gap:10px;font-size:13px}
.dsh-astelume progress{width:100%;accent-color:var(--dsw-alias-brand-primary)}
.dsh-astelume input[type=checkbox]{flex:none;accent-color:var(--dsw-alias-brand-primary);margin:0;cursor:pointer}
.dsh-astelume input[role=switch]{appearance:none;position:relative;width:36px;height:21px;padding:0;border:1px solid currentColor;border-radius:12px}
.dsh-astelume input[role=switch]::before{content:'';display:block;position:absolute;top:3px;left:3px;border-radius:50%;width:13px;height:13px;background:currentColor}
.dsh-astelume input[role=switch]:checked{background:var(--dsw-alias-brand-primary,currentColor);border-color:transparent}
.dsh-astelume input[role=switch]:checked::before{left:18px;background:var(--dsw-alias-bg-layer-1,white)}
.dsh-astelume .ast-list label{flex-wrap:nowrap;padding:5px 4px;border-radius:6px;cursor:pointer}
.dsh-astelume .ast-list label:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-astelume .ast-url{user-select:all;font-size:12px;overflow-wrap:anywhere}
.dsh-astelume .ast-table{overflow:auto;max-height:300px}
.dsh-astelume h3,.dsh-astelume h4,.dsh-astelume p{margin:0}
.dsh-astelume h3{font-size:15px;font-weight:600}
.dsh-astelume h4{font-size:13px;font-weight:600}
.dsh-astelume small{font-size:12px}
.dsh-astelume .ast-card{display:grid;gap:12px;padding:16px;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.dsh-astelume .ast-card-hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dsh-astelume .ast-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dsh-astelume .ast-muted{color:var(--dsw-alias-label-secondary,inherit);opacity:.78;font-size:13px}
.dsh-astelume .ast-badge{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:500;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}
.dsh-astelume .ast-badge-ok{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dsh-astelume .ast-badge-warn{border-color:currentColor}
.dsh-astelume .ast-stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,128px),1fr));gap:10px}
.dsh-astelume .ast-stat{padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);display:grid;gap:2px}
.dsh-astelume .ast-stat-lbl{font-size:12px;opacity:.72}
.dsh-astelume .ast-stat-val{font-size:16px;font-weight:600;overflow-wrap:anywhere}
.dsh-astelume .ast-stat-sub{font-size:11px;opacity:.72;overflow-wrap:anywhere}
.dsh-astelume .ast-code-box{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.dsh-astelume .ast-code{font-size:22px;letter-spacing:.1em;font-weight:600}
.dsh-astelume button,.dsh-astelume select,.dsh-astelume input[type=search],.dsh-astelume input[type=password],.dsh-astelume input[type=url],.dsh-astelume input:not([type]),.dsh-astelume input[type=number],.dsh-astelume textarea{font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;padding:7px 10px;max-width:100%}
.dsh-astelume button{cursor:pointer}
.dsh-astelume button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.dsh-astelume :disabled{opacity:.5;cursor:not-allowed}
.dsh-astelume :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsh-astelume label{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dsh-astelume .ast-field{align-items:stretch;flex-direction:column;gap:4px}
.dsh-astelume .ast-list{max-height:220px;overflow:auto;display:grid;gap:6px;padding:8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px}
.dsh-astelume .ast-chips{display:flex;gap:6px;flex-wrap:wrap}
.dsh-astelume .ast-chip{padding:4px 10px;border-radius:999px;font-size:12px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}
.dsh-astelume .ast-chip-active{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:600}
.dsh-astelume pre,.dsh-astelume textarea{white-space:pre-wrap;overflow-wrap:anywhere;font-family:monospace;font-size:12px;width:100%}
.dsh-astelume pre{max-height:240px;overflow:auto;margin:0;padding:8px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.dsh-astelume textarea{min-height:150px}
.dsh-astelume code{overflow-wrap:anywhere}
.dsh-astelume .ast-alert,.dsh-astelume .ast-notice{border-left:3px solid currentColor;padding:8px 12px;border-radius:4px;background:var(--dsw-alias-bg-layer-2)}
.dsh-astelume fieldset{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:10px 12px;display:grid;gap:6px;margin:0}
.dsh-astelume table{font-size:12px;border-collapse:collapse;width:100%}
.dsh-astelume th,.dsh-astelume td{text-align:left;padding:6px;border-bottom:.5px solid var(--dsw-alias-border-l2)}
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
