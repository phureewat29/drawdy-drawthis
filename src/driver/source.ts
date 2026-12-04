import type { Rect } from "../lib/place.ts";
import type { Crop, SelectionInfo } from "../shared/protocol.ts";
import type { Ddp } from "./ddp.ts";

/** What Draw This! draws from: pixels, and where they sit on the board. */
export type Source = {
    /** The selected elements. */
    ids: string[];
    /** Their area on the board; the drawing gets the same size. */
    rect: Rect;
    image: Blob;
    /** For a cropped image: the part of `image` that shows. */
    crop: Crop | null;
};

const selectedIds = async (ddp: Ddp) =>
    (await ddp.call("command:scene:get-current-selected-drawdy-elements")).drawdyElementIds;

const lone = async (ddp: Ddp, ids: string[]) => {
    if (ids.length !== 1) return null;
    const { drawdyElements } = await ddp.call("command:scene:get-drawdy-elements", {
        drawdyElementIds: ids,
        properties: ["type", "x", "y", "width", "height", "crop"],
    });
    return drawdyElements[0] ?? null;
};

/** What is selected, as the panel describes it. */
export const describeSelection = async (ddp: Ddp): Promise<SelectionInfo> => {
    const ids = await selectedIds(ddp);
    if (ids.length === 0) return { kind: "none" };
    const element = await lone(ddp, ids);
    return element?.type === "image" ? { kind: "image" } : { kind: "elements", count: ids.length };
};

const isCrop = (crop: unknown): crop is Crop => {
    const c = crop as Crop | undefined;
    return Array.isArray(c?.topLeft) && Array.isArray(c?.bottomRight);
};

/**
 * The selection's pixels: a lone image's own source at full resolution (with
 * its crop), or else a snapshot of everything selected, as it looks.
 */
export const readSource = async (ddp: Ddp): Promise<Source | null> => {
    const ids = await selectedIds(ddp);
    if (ids.length === 0) return null;
    const element = await lone(ddp, ids);
    if (
        element?.type === "image" &&
        element.x !== undefined &&
        element.y !== undefined &&
        element.width &&
        element.height
    ) {
        const { blob } = await ddp.call("command:scene:get-image-source", { drawdyElementId: element.id });
        const crop = isCrop(element.crop) ? element.crop : null;
        return { ids, rect: { x: element.x, y: element.y, width: element.width, height: element.height }, image: blob, crop };
    }
    const { rect } = await ddp.call("command:scene:query-combined-rect", { drawdyElementIds: ids });
    if (!rect || rect.width < 1 || rect.height < 1) return null;
    const { png } = await ddp.call("command:scene:capture-screenshot", { area: rect });
    return { ids, rect, image: png, crop: null };
};
