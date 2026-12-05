import { describe, expect, it } from "@jest/globals";
import { labelElement, strokeElement } from "./draw/elements.ts";
import { textWidth } from "./draw/plan.ts";
import { classifyPixels } from "./picture.ts";
import { gapFor, placeBeside, union } from "./place.ts";

const tag = { groupId: "g1", meta: { drawThis: { run: "r1" } } };

describe("elements", () => {
    it("makes a freedraw with flat, rounded points and its bounds", () => {
        const el = strokeElement(
            {
                points: [
                    [10.123, 20.987],
                    [30, 5],
                ],
                color: "#ff0000",
                width: 1.234,
                opacity: 0.5,
                dash: "solid",
            },
            "id1",
            tag
        );
        expect(el).toMatchObject({
            type: "freedraw",
            drawdyElementId: "id1",
            points: [10.12, 20.99, 30, 5],
            width: 19.88,
            height: 15.99,
            strokeWidth: 1.23,
            spline: true,
            opacity: 0.5,
            groupId: "g1",
            meta: tag.meta,
        });
    });

    it("keeps a centred label centred when it widens the box", () => {
        const el = labelElement(
            { x: 100, y: 50, width: 80, text: "Hi", fontSize: 16, color: "#000", opacity: 1, align: "center" },
            "id2",
            tag
        );
        if (el.type !== "text") throw new Error("expected text");
        expect(el.x + el.width! / 2).toBeCloseTo(140);
        expect(el.fontFamily).toBe("handwriting");
    });

    it("measures wide characters a full em", () => {
        expect(textWidth("ab", 10)).toBeCloseTo(12.4);
        expect(textWidth("图表", 10)).toBe(20);
    });
});

describe("placement", () => {
    const source = { x: 0, y: 0, width: 100, height: 80 };

    it("goes right of the picture when that is clear", () => {
        expect(placeBeside(source, [])).toEqual({ x: 100 + gapFor(source), y: 0, width: 100, height: 80 });
    });

    it("moves past whatever is in the way", () => {
        const spot = placeBeside(source, [{ x: 150, y: 10, width: 50, height: 20 }], 40);
        expect(spot.x).toBe(240);
    });

    it("ignores things above or below its row", () => {
        expect(placeBeside(source, [{ x: 150, y: 400, width: 50, height: 20 }], 40).x).toBe(140);
    });

    it("unions rects", () => {
        expect(union([source, { x: 200, y: -10, width: 10, height: 10 }])).toEqual({ x: 0, y: -10, width: 210, height: 90 });
    });
});

describe("picture kind", () => {
    const pixels = (n: number, color: (i: number) => [number, number, number]) => {
        const data = new Uint8ClampedArray(n * 4);
        for (let i = 0; i < n; i++) data.set([...color(i), 255], i * 4);
        return data;
    };

    it("reads flat colours as a drawing", () => {
        expect(classifyPixels(pixels(4096, (i) => (i % 3 === 0 ? [0, 0, 0] : [255, 255, 255])))).toBe("drawing");
    });

    it("reads a spread of colours as a photo", () => {
        let seed = 1;
        const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) & 255;
        expect(classifyPixels(pixels(4096, () => [rand(), rand(), rand()]))).toBe("photo");
    });
});
