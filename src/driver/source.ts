import { PHOTO_SIDE, type Photo } from "../lib/draw/photo.ts";
import type { Rect } from "../lib/place.ts";
import type { Size } from "../lib/read/lines.ts";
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

/** The source's pixels, and the size of the part of it that shows, in its own pixels. */
export type Shown = { photo: Photo; picture: Size };

/**
 * The source's pixels as the model sees them (cropped, flattened onto
 * white), at most PHOTO_SIDE on the long side, for pens to take the photo's
 * colours, with the size they were scaled from. Null where it doesn't
 * decode here (an SVG, no OffscreenCanvas in this runtime): the drawing
 * then keeps the model's colours, and its words are not read apart.
 */
export const readPhoto = async ({ image, crop }: Pick<Source, "image" | "crop">): Promise<Shown | null> => {
    if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
    try {
        const bitmap = await createImageBitmap(image);
        try {
            const [x0, y0] = crop?.topLeft ?? [0, 0];
            const [x1, y1] = crop?.bottomRight ?? [1, 1];
            const [sx, sy] = [x0 * bitmap.width, y0 * bitmap.height];
            const [sw, sh] = [Math.max(1, (x1 - x0) * bitmap.width), Math.max(1, (y1 - y0) * bitmap.height)];
            const fit = Math.min(1, PHOTO_SIDE / Math.max(sw, sh));
            const [width, height] = [Math.max(1, Math.round(sw * fit)), Math.max(1, Math.round(sh * fit))];
            const ctx = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
            if (!ctx) return null;
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, width, height);
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, width, height);
            const photo = { width, height, data: ctx.getImageData(0, 0, width, height).data };
            return { photo, picture: { width: Math.round(sw), height: Math.round(sh) } };
        } finally {
            bitmap.close();
        }
    } catch {
        return null;
    }
};
