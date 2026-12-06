import type { Rect } from "../lib/place.ts";
import type { Ddp } from "./ddp.ts";

/** Screen space taken by the Draw This! panel on the right and Drawdy's toolbar on top. */
const PANEL_WIDTH = 340;
const TOOLBAR_HEIGHT = 72;
const MARGIN = 48;
/** Below this much free width or height, UI is covered rather than avoided. */
const MIN_FREE = 200;
const MAX_ZOOM = 1;

/** Flies the camera so `rect` fills the screen left free by the panel and the toolbar, or goes under them on a small window. */
export const focus = async (ddp: Ddp, rect: Rect) => {
    const screen = await ddp.tryCall("command:dom:window-size");
    const width = screen?.width ?? 1280;
    const height = screen?.height ?? 800;
    const fits = (covered: number, size: number) => size - covered - 2 * MARGIN >= MIN_FREE;
    const right = fits(PANEL_WIDTH, width) ? PANEL_WIDTH : 0;
    const top = fits(TOOLBAR_HEIGHT, height) ? TOOLBAR_HEIGHT : 0;
    const freeWidth = Math.max(width - right - 2 * MARGIN, 1);
    const freeHeight = Math.max(height - top - 2 * MARGIN, 1);
    const zoom = Math.min(MAX_ZOOM, freeWidth / Math.max(rect.width, 1), freeHeight / Math.max(rect.height, 1));
    // Padding in canvas units, so fitting the padded rect leaves `rect` exactly in the free area.
    const padded: Rect = {
        x: rect.x - MARGIN / zoom,
        y: rect.y - (top + MARGIN) / zoom,
        width: rect.width + (right + 2 * MARGIN) / zoom,
        height: rect.height + (top + 2 * MARGIN) / zoom,
    };
    await ddp.tryCall("command:camera:fly-to-rect", { rect: padded, flyDurationMs: 600, zoom: MAX_ZOOM });
};
