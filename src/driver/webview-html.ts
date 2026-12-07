import { appIcon } from "../shared/app-icon.ts";
import { TRANSFORMERS, type WebviewConfig } from "../shared/protocol.ts";
import { createDepot } from "../webview/depot.ts";
import { createEngine } from "../webview/engine.ts";
import { webviewMain } from "../webview/main.ts";
import { PANEL_CSS, panelBody } from "../webview/markup.ts";
import { createPanel } from "../webview/panel.ts";
import { createReader } from "../webview/reader.ts";

/** Nothing in an inline script may close the element or open the HTML parser's escaped-script states. */
const inlineSafe = (js: string): string =>
    js
        .replace(/<\/script/gi, "<\\/script")
        .replace(/<!--/g, "\\x3C!--")
        .replace(/<script/gi, "\\x3Cscript");

/** Each webview function is serialized on its own, since the marketplace builds one plain file. */
const webviewScript = (config: WebviewConfig): string =>
    [
        `const createDepot = ${createDepot.toString()};`,
        `const createEngine = ${createEngine.toString()};`,
        `const createReader = ${createReader.toString()};`,
        `const createPanel = ${createPanel.toString()};`,
        `(${webviewMain.toString()})(${JSON.stringify(config)}, { createDepot, createEngine, createReader, createPanel });`,
    ].join("\n");

/** The webview imports transformers.js as "transformers"; the browser checks it against the pinned hash. */
const IMPORT_MAP = {
    imports: { transformers: TRANSFORMERS.url },
    integrity: { [TRANSFORMERS.url]: TRANSFORMERS.integrity },
};

export const webviewHtml = (themeCss: string, config: WebviewConfig): string => `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<script type="importmap">${JSON.stringify(IMPORT_MAP)}</script>
<style id="theme">:root{${themeCss}}</style>
<style>${PANEL_CSS}</style>
</head>
<body>
${panelBody(appIcon(40))}
<script type="module">${inlineSafe(webviewScript(config))}</script>
</body>
</html>`;
