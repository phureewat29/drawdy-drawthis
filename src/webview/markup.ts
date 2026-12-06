/** The panel's static markup and styles. Colours, type and spacing come from Drawdy's `--dd-*` tokens. */

import { ICONS } from "../shared/icons.ts";

export const PANEL_CSS = `
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body {
    font-family: var(--dd-font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
    font-size: var(--dd-type-body-size, 13px); line-height: var(--dd-type-body-line, 1.45);
    background: var(--dd-surface-panel, #fff); color: var(--dd-text-primary, #111);
    display: flex; flex-direction: column; height: 100vh; overflow: hidden;
}
button { font: inherit; color: inherit; }
.icon { width: var(--dd-icon-sm, 16px); height: var(--dd-icon-sm, 16px); flex: none; }
.muted { color: var(--dd-text-secondary, #666); }
.small { font-size: var(--dd-type-caption-size, 11px); line-height: 1.4; }
.error { color: var(--dd-status-danger, #ef4444); overflow-wrap: anywhere; }
[hidden] { display: none !important; }
b { font-weight: 600; color: var(--dd-text-primary, #111); }

main { flex: 1; overflow-y: auto; padding: var(--dd-space-16, 16px); display: flex; flex-direction: column; }
section { display: flex; flex-direction: column; gap: var(--dd-space-12, 12px); }
#work { flex: 1; min-height: 0; }
.intro .mark { width: 40px; height: 40px; }
.intro .mark svg { display: block; }
.intro h2 { margin: 0; font-size: var(--dd-type-heading-size, 15px); font-weight: var(--dd-type-heading-weight, 600); }
.intro p { margin: 0; }

.bar { height: 3px; border-radius: 2px; background: var(--dd-border-subtle, #e5e5e5); overflow: hidden; }
.bar > div { height: 100%; width: 0; background: var(--dd-accent, #6366f1); transition: width .2s; }
/* Progress with no measure: a moving bar. */
.bar.indeterminate > div { width: 30% !important; animation: sweep 1.2s ease-in-out infinite; }
@keyframes sweep { from { transform: translateX(-100%) } to { transform: translateX(340%) } }

.action {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; min-width: 0;
    width: 100%; height: 38px; padding: 0 12px; border-radius: var(--dd-radius-md, 8px);
    font-weight: var(--dd-type-label-weight, 600); cursor: pointer;
    border: 1px solid var(--dd-border-medium, #e5e5e5); background: var(--dd-control-surface, #fff);
}
.action:hover:not(:disabled) { background: var(--dd-interaction-hover, rgba(0,0,0,.05)); }
.action:focus-visible, .link:focus-visible { outline: 2px solid var(--dd-focus-ring, #6366f1); outline-offset: 2px; }
.action:disabled { opacity: .5; cursor: default; }
.action.primary { background: var(--dd-accent, #6366f1); border-color: transparent; color: var(--dd-on-accent, #fff); }
.action.primary:hover:not(:disabled) { background: var(--dd-accent-hover, #4f46e5); }
.link {
    border: 0; background: none; padding: 0; cursor: pointer; white-space: nowrap; flex: none;
    color: var(--dd-text-secondary, #666); font-size: var(--dd-type-caption-size, 11px);
    text-decoration: underline; text-underline-offset: 2px;
}
.link:hover { color: var(--dd-text-primary, #111); }
.link.danger { color: var(--dd-status-danger, #ef4444); }

.status { display: flex; flex-direction: column; gap: 6px; }
.status-line { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
#status-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
#status-time { font-variant-numeric: tabular-nums; flex: none; }

#notice { padding: 8px 10px; border-radius: var(--dd-radius-md, 8px); font-size: 12px; background: var(--dd-surface-section, rgba(0,0,0,.05)); }
#notice.error { color: var(--dd-status-danger, #ef4444); background: var(--dd-status-danger-subtle, rgba(239,68,68,.08)); }
#notice.success { color: var(--dd-status-success, #16a34a); background: var(--dd-status-success-subtle, rgba(22,163,74,.08)); }

/* The live feed: a terminal-style log of what the drawing is doing, filling the room below the status. */
#feed {
    flex: 1 1 0; min-height: 120px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain;
    padding: 8px; border-radius: var(--dd-radius-md, 6px);
    background: var(--dd-surface-section, rgba(0,0,0,.04)); color: var(--dd-text-secondary, #666);
    /* Drawdy's mono token ends in the generic monospace, which Chrome draws as Courier; its own font comes first here too. */
    font-family: "DM Mono", SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
    font-size: 10px; line-height: 14px; font-variant-numeric: tabular-nums;
    scrollbar-width: thin; scrollbar-color: var(--dd-border-strong, rgba(0,0,0,.16)) transparent;
}
/* Wrapped lines hang under the time, so each line starts clear. */
.ln { padding-left: 2ch; text-indent: -2ch; overflow-wrap: anywhere; }
.ln .t { color: var(--dd-text-tertiary, #999); margin-right: 1ch; }
.ln .k { display: inline-block; min-width: 5ch; margin-right: 1ch; text-indent: 0; color: var(--kind); }
/* Each kind's tag, mixed toward the text colour so it reads on light and dark boards alike. */
.ln.model { --kind: color-mix(in oklab, var(--dd-accent-text, #6366f1) 70%, var(--dd-text-primary, #111)); }
.ln.svg { --kind: var(--dd-text-tertiary, #999); }
.ln.text { --kind: color-mix(in oklab, var(--dd-status-info, #3b82f6) 75%, var(--dd-text-primary, #111)); }
.ln.photo { --kind: color-mix(in oklab, color-mix(in oklab, var(--dd-status-info, #3b82f6), var(--dd-status-danger, #ef4444)) 75%, var(--dd-text-primary, #111)); }
.ln.skip { --kind: var(--dd-text-tertiary, #999); color: var(--dd-text-tertiary, #999); }
.ln.loop { --kind: color-mix(in oklab, color-mix(in oklab, var(--dd-status-warning, #eab308) 60%, var(--dd-status-danger, #ef4444)) 80%, var(--dd-text-primary, #111)); }
.ln.board { --kind: color-mix(in oklab, color-mix(in oklab, var(--dd-status-success, #16a34a) 70%, var(--dd-status-info, #3b82f6)) 75%, var(--dd-text-primary, #111)); }
.ln.error { --kind: var(--dd-status-danger, #ef4444); color: var(--dd-status-danger, #ef4444); }

footer { padding: 0 16px 14px; }
`;

export const panelBody = (appIcon: string) => `
<main>
  <section id="boot" class="muted">Starting…</section>

  <section id="unsupported" class="intro" hidden>
    <div class="mark">${appIcon}</div>
    <h2>This browser can't run Draw This!</h2>
    <p id="unsupported-reason" class="muted"></p>
  </section>

  <section id="setup" class="intro" hidden>
    <div class="mark">${appIcon}</div>
    <h2>Redraw a photo by hand</h2>
    <p class="muted">Select a photo of whiteboard notes, a sketch or a plan and watch it get redrawn beside it, stroke by stroke. It runs in your browser after a one-time download of <b id="setup-size">2.5 GB</b>.</p>
    <button id="download" class="action primary" type="button">${ICONS.download}<span id="download-label">Download</span></button>
    <div id="setup-progress" class="status" hidden>
      <div class="bar"><div></div></div>
      <span id="setup-detail" class="muted small"></span>
    </div>
    <p id="setup-error" class="error small" role="alert" hidden></p>
  </section>

  <section id="work" hidden>
    <button id="draw" class="action primary" type="button">${ICONS.draw}<span id="draw-label">Draw This!</span></button>
    <button id="stop" class="action" type="button" hidden>${ICONS.stop}<span>Stop</span></button>
    <div id="status" class="status" role="status" hidden>
      <div class="status-line">
        <span id="status-text"></span>
        <span id="status-time" class="muted small"></span>
        <button id="remove" class="link" type="button" hidden>Remove</button>
      </div>
      <div id="status-bar" class="bar"><div></div></div>
      <span id="status-note" class="muted small" hidden></span>
    </div>
    <div id="notice" role="status" hidden></div>
    <div id="feed" role="log" aria-live="off" aria-label="What the drawing is doing" hidden></div>
  </section>
</main>
<footer id="footer" hidden><button id="forget" class="link" type="button">Remove download</button></footer>
`;
