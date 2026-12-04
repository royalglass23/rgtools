// Precision tokens mirrored from app/globals.css for the standalone ServiceM8 document.
export const OPS_STYLES = String.raw`
:root{--canvas:#f4f7f9;--surface:#fff;--subtle:#edf3f5;--ink:#102b3a;--secondary:#405d69;--muted:#5d747e;--border:#d8e5e8;--strong-border:#afc0c5;--accent:#087b87;--accent-soft:#e3f6f8;--critical:#ba3037}
body[data-ops-view] *{box-sizing:border-box}
body[data-ops-view]{font-family:Arial,sans-serif;margin:0;padding:20px;color:var(--ink);background:var(--surface);font-size:14px;line-height:1.45}
body[data-ops-view] main{max-width:1600px;margin:auto}
body[data-ops-view] h1{font-size:22px;line-height:1.25;margin:16px 0 8px}
body[data-ops-view] h2{font-size:18px;margin:0 0 12px}
body[data-ops-view] h3{font-size:15px;margin:0 0 8px}
body[data-ops-view] p{margin:8px 0 12px}
body[data-ops-view] section{margin:24px 0}
body[data-ops-view] button,body[data-ops-view] input,body[data-ops-view] select,body[data-ops-view] textarea{font:inherit}
body[data-ops-view] button,body[data-ops-view] .btn{cursor:pointer;border:1px solid var(--strong-border);border-radius:3px;background:var(--surface);color:var(--ink);padding:8px 12px;min-height:36px;height:auto;line-height:inherit;font-weight:400;box-shadow:none;text-shadow:none}
body[data-ops-view] button:hover,body[data-ops-view] .btn:hover,body[data-ops-view] button:focus,body[data-ops-view] button:active{background:var(--subtle);border-color:var(--accent);color:var(--ink);box-shadow:none}
body[data-ops-view] button:disabled{cursor:default;opacity:.55}
body[data-ops-view] .btn-primary{background:var(--accent);color:#fff;border-color:var(--accent)}
body[data-ops-view] .btn-primary:hover,body[data-ops-view] .btn-primary:focus,body[data-ops-view] .btn-primary:active{background:var(--ink);color:var(--surface);border-color:var(--ink)}
body[data-ops-view] button:focus-visible,body[data-ops-view] summary:focus-visible,body[data-ops-view] a:focus-visible,body[data-ops-view] input:not([disabled]):focus-visible,body[data-ops-view] select:focus-visible,body[data-ops-view] textarea:not([disabled]):focus-visible{outline:2px solid var(--accent);outline-offset:3px}
body[data-ops-view] a{color:var(--accent)}
body[data-ops-view] form{margin:8px 0}
body[data-ops-view] label{display:block;margin:8px 0;font-weight:600}
body[data-ops-view] input:not([type=checkbox]):not([type=hidden]),body[data-ops-view] select,body[data-ops-view] textarea{display:block;max-width:100%;padding:8px;border:1px solid var(--strong-border);border-radius:3px;background:var(--surface);color:var(--ink);font-weight:400}
body[data-ops-view] input:not([disabled]):focus,body[data-ops-view] select:not([disabled]):focus,body[data-ops-view] textarea:not([disabled]):focus{border-color:var(--accent);box-shadow:none}
body[data-ops-view] textarea{width:100%;min-height:90px}
body[data-ops-view] fieldset{border:1px solid var(--border);padding:16px;margin:12px 0;border-radius:3px}
body[data-ops-view] legend{font-weight:bold}
body[data-ops-view] details{margin:8px 0}
body[data-ops-view] summary{cursor:pointer;min-height:32px;padding:6px 0}
body[data-ops-view] nav.toolbar,body[data-ops-view] .toolbar,body[data-ops-view] .comparison{display:flex;flex-wrap:wrap;gap:12px;align-items:end}
body[data-ops-view] .toolbar{padding:12px 0}
body[data-ops-view] .toolbar form,body[data-ops-view] .toolbar label{margin:0}
body[data-ops-view] .toolbar.filter-toolbar{align-items:end}
body[data-ops-view] .filter-toolbar label{display:grid;gap:4px}
body[data-ops-view] .filter-toolbar input:not([type=hidden]),body[data-ops-view] .filter-toolbar select,body[data-ops-view] .filter-toolbar button{height:40px;margin:0}
body[data-ops-view] .navigation-form{display:inline-block;margin:0}
body[data-ops-view] .page-footer{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:end;gap:8px;padding:12px 0}
body[data-ops-view] .page-navigation{grid-column:2;display:flex;justify-content:center;gap:8px}
body[data-ops-view] .page-meta{grid-column:3;display:flex;justify-content:flex-end;flex-wrap:wrap;align-items:center;gap:8px;text-align:right}
body[data-ops-view] .page-size-control{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:6px;margin:0}
body[data-ops-view] .page-size-control label{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:6px;margin:0}
body[data-ops-view] .page-size-control select{min-height:36px;margin:0}
body[data-ops-view] .page-count{font-size:13px;color:var(--secondary);font-variant-numeric:tabular-nums}
body[data-ops-view] .dashboard-footer{max-width:1600px;margin:24px auto 0;padding:16px 0 8px;border-top:1px solid var(--border);text-align:center}
body[data-ops-view] .comparison{align-items:stretch;gap:24px}
body[data-ops-view] .comparison>section{flex:1;min-width:260px;border-top:2px solid var(--border);padding-top:16px}
body[data-ops-view] .table-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:3px}
body[data-ops-view] table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
body[data-ops-view] th,body[data-ops-view] td{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
body[data-ops-view] th{background:var(--subtle);font-size:12px;font-weight:600;white-space:nowrap}
body[data-ops-view] tbody tr:last-child td{border-bottom:0}
body[data-ops-view] tbody tr:hover{background:var(--canvas)}
body[data-ops-view] td{min-width:100px}
body[data-ops-view] td:first-child{min-width:190px}
body[data-ops-view] .source-text,body[data-ops-view] dd{white-space:pre-wrap;overflow-wrap:anywhere}
body[data-ops-view] .source-text{display:block}
body[data-ops-view] .source-details{color:var(--secondary);border-bottom:1px solid var(--border);padding-bottom:8px}
body[data-ops-view] .source-details>summary{font-size:13px}
body[data-ops-view] .source-details p{max-width:90ch}
body[data-ops-view] .source-freshness{font-size:13px;color:var(--muted);margin:8px 0}
body[data-ops-view] .values{display:grid;grid-template-columns:minmax(130px,1fr) minmax(0,2fr);gap:8px 16px;max-width:780px;margin:12px 0}
body[data-ops-view] .values dt{font-weight:600;color:var(--secondary)}
body[data-ops-view] .values dd{margin:0;font-variant-numeric:tabular-nums}
body[data-ops-view] .check input{margin-right:8px}
body[data-ops-view] .dashboard-list{list-style:none;padding:0}
body[data-ops-view] .dashboard-list li{padding:16px 0;border-bottom:1px solid var(--border)}
body[data-ops-view] [role=alert]{color:var(--critical)}
body[data-ops-view] [data-ops-status]:empty{display:none}
body[data-ops-view] [data-ops-status]:not(:empty){padding:12px;background:var(--accent-soft);border:1px solid var(--border)}
body[data-ops-view] .review-form{max-width:780px}
body[data-ops-view] .review-form label{max-width:650px}
body[data-ops-view] .review-form input:not([type=checkbox]):not([type=hidden]),body[data-ops-view] .review-form select{width:100%}
body[data-ops-view] .loss-review-trigger{margin-top:8px;background:var(--accent-soft);border-color:var(--accent);font-weight:600}
body[data-ops-view] .loss-row-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
body[data-ops-view] .loss-row-actions .loss-review-trigger{margin-top:0}
body[data-ops-view] .review-action>summary{display:inline-flex;align-items:center;gap:10px;font-weight:600;list-style:none}
body[data-ops-view] .review-action>summary::-webkit-details-marker{display:none}
body[data-ops-view] .review-action>summary::after{content:"";width:7px;height:7px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg);margin-bottom:4px}
body[data-ops-view] .review-action[open]>summary::after{transform:rotate(225deg);margin:4px 0 0}
body[data-ops-view] .review-form [data-review-outcomes][hidden]{display:none}
body[data-ops-view] .review-form [data-review-outcomes]{border:0;border-top:1px solid var(--border);padding:0 0 4px;margin:12px 0}
body[data-ops-view] .review-form textarea{min-height:72px}
body[data-ops-view] .review-footer{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
body[data-ops-view] .review-footer form{margin:0}
body[data-ops-view] .review-unavailable button{margin-right:8px}
body[data-ops-view] .review-context{border-top:1px solid var(--border);padding-top:8px}
body[data-ops-view] .review-history{border-top:1px solid var(--border);padding-top:16px;scroll-margin-block:16px}
body[data-ops-view] .review-history summary{font-weight:600}
body[data-ops-view] .material-trigger{display:block;color:var(--accent);text-decoration:underline;text-decoration-style:dotted;text-underline-offset:4px;padding:6px 0;min-height:40px;border:0;background:transparent;text-align:left}
body[data-ops-view] .material-trigger:hover,body[data-ops-view] .material-trigger:focus,body[data-ops-view] .material-trigger:active{background:transparent}
body[data-ops-view] .ops-preview{position:fixed;z-index:1000;width:min(32rem,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;padding:16px;background:var(--surface);border:1px solid var(--strong-border);border-radius:3px;box-shadow:0 6px 24px #102b3a26}
body[data-ops-view] .ops-preview[hidden]{display:none}
body[data-ops-view] .preview-heading{display:flex;justify-content:space-between;align-items:start;gap:16px;margin-bottom:12px}
body[data-ops-view] .preview-heading h3{margin:6px 0}
body[data-ops-view] .ops-preview .source-text{margin:0}
body[data-ops-view] .source-fallback{font-size:12px;color:var(--muted)}
body[data-ops-view] .metric-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border:1px solid var(--border);border-radius:3px;margin:20px 0}
body[data-ops-view] .metric-grid form{display:block;margin:0}
body[data-ops-view] .metric-button{display:flex;flex-direction:column;align-items:start;gap:4px;width:100%;height:100%;padding:14px 16px;border:0;border-radius:0;border-bottom:1px solid var(--border);border-right:1px solid var(--border);text-align:left}
body[data-ops-view] .metric-label{font-size:12px;color:var(--secondary)}
body[data-ops-view] .metric-value{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}
body[data-ops-view] .periods button[aria-current=true]{background:var(--accent-soft);border-color:var(--accent);color:var(--accent)}
body[data-ops-view] .context-note{font-size:13px;color:var(--muted);max-width:100ch}
body[data-ops-view] .quote-progress{list-style:none;padding:0;margin:0;border-top:1px solid var(--border)}
body[data-ops-view] .quote-progress li{display:grid;grid-template-columns:minmax(210px,1fr) minmax(120px,2fr);align-items:center;border-bottom:1px solid var(--border);gap:16px;padding:8px 0}
body[data-ops-view] .quote-progress .navigation-form{display:block}
body[data-ops-view] .progress-button{display:grid;grid-template-columns:1fr auto;gap:6px 12px;width:100%;text-align:left;border:0;background:transparent;padding:8px}
body[data-ops-view] .progress-track{grid-column:1/-1;height:5px;background:var(--subtle);overflow:hidden}
body[data-ops-view] .progress-track>span{display:block;height:100%;background:var(--accent)}
body[data-ops-view] .progress-count{font-weight:600;font-variant-numeric:tabular-nums}
body[data-ops-view] .progress-meta{display:flex;justify-content:space-between;gap:12px;color:var(--secondary);font-size:13px}
body[data-ops-view] .progress-meta strong{font-variant-numeric:tabular-nums;color:var(--ink)}
body[data-ops-view] .quote-sections{display:grid;grid-template-columns:1fr 1fr;gap:24px}
body[data-ops-view] .quote-sections>section{min-width:0}
body[data-ops-view] .quote-rows{list-style:none;padding:0;margin:0}
body[data-ops-view] .quote-rows>li{padding:12px 0;border-bottom:1px solid var(--border)}
body[data-ops-view] .quote-rows .navigation-form button{padding:0;border:0;background:transparent;color:var(--accent);font-weight:600;text-align:left;min-height:30px}
body[data-ops-view] .quote-rows p{margin:4px 0;font-size:13px;color:var(--secondary)}
body[data-ops-view] .quote-rows .quote-last-opened{font-size:12px;color:var(--muted)}
body[data-ops-view] .engagement-details{margin:6px 0 0}
body[data-ops-view] .engagement-details summary{font-size:12px;color:var(--accent);padding:4px 0;min-height:28px}
body[data-ops-view] .engagement-details .values{font-size:13px;background:var(--canvas);padding:12px;margin:0;grid-template-columns:1fr 1fr}
body[data-ops-view] .quote-detail-layout{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:24px}
body[data-ops-view] .quote-detail-layout>section{min-width:0}
@media(max-width:800px){body[data-ops-view]{padding:12px}
body[data-ops-view] .metric-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
body[data-ops-view] .quote-sections,body[data-ops-view] .quote-detail-layout{grid-template-columns:1fr;gap:0}
body[data-ops-view] .comparison>section{min-width:100%}
body[data-ops-view] .quote-progress li{grid-template-columns:1fr;gap:0}
body[data-ops-view] .progress-meta{padding:0 8px 8px}
body[data-ops-view] .toolbar{align-items:stretch}
body[data-ops-view] .page-footer{grid-template-columns:minmax(0,1fr)}
body[data-ops-view] .page-navigation,body[data-ops-view] .page-meta{grid-column:1}
body[data-ops-view] .values{grid-template-columns:minmax(110px,1fr) minmax(0,2fr)}
}
`
