import { describe, expect, it } from "@jest/globals";
import { labelElement, strokeElement } from "./draw/elements.ts";
import { textWidth } from "./draw/plan.ts";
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

    it("makes the board's own box, ellipse and arrow for a stroke with a form", () => {
        const stroke = { points: [[0, 0], [10, 0]] as [number, number][], color: "#2054b4", width: 2.345, opacity: 1, dash: "dashed" as const };
        expect(strokeElement({ ...stroke, form: { kind: "box", bounds: { x: 10, y: 20, width: 30.456, height: 40 }, radius: 0 } }, "b", tag)).toMatchObject({
            type: "shape",
            componentType: "rect",
            x: 10,
            y: 20,
            width: 30.46,
            height: 40,
            strokeColor: "#2054b4",
            fillColor: "transparent",
            strokeWidth: 2.35,
            strokeDash: "dashed",
            cornerRadius: 0,
            roughness: 1,
            groupId: "g1",
            meta: tag.meta,
        });
        expect(strokeElement({ ...stroke, form: { kind: "ellipse", bounds: { x: 0, y: 0, width: 50, height: 20 } } }, "e", tag)).toMatchObject({ type: "shape", componentType: "circle", width: 50, height: 20 });
        expect(strokeElement({ ...stroke, form: { kind: "arrow", points: [[0, 0], [50, 10], [100, 0]] } }, "a", tag)).toMatchObject({
            type: "arrow",
            from: [0, 0],
            to: [100, 0],
            bend: [[50, 10]],
            color: "#2054b4",
            strokeDash: "dashed",
            groupId: "g1",
        });
        expect(strokeElement({ ...stroke, form: { kind: "arrow", points: [[0, 0], [100, 0]] } }, "a", tag)).not.toHaveProperty("bend");
    });

    it("keeps a centred label centred when it widens the box", () => {
        const el = labelElement(
            { x: 100, y: 50, width: 80, text: "Hi", fontSize: 16, color: "#000", modelColor: "#000", opacity: 1, align: "center" },
            "id2",
            tag
        );
        if (el.type !== "text") throw new Error("expected text");
        expect(el.x + el.width! / 2).toBeCloseTo(140);
        expect(el.fontFamily).toBe("handwriting");
    });

    it("measures text in the board's handwriting, wide characters a full em", () => {
        // "a" and "b" are 0.614 and 0.672 em wide in the handwriting font; "l" far narrower than "m".
        expect(textWidth("ab", 10)).toBeCloseTo(12.86);
        expect(textWidth("l", 10)).toBeLessThan(textWidth("m", 10) / 3);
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
