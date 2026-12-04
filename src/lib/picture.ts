/**
 * Guesses whether a picture is a drawing (flat colours: diagrams, charts,
 * line art, illustrations) or a photo, from a small RGBA thumbnail.
 *
 * Self-contained on purpose: it is serialized into the webview, so it may
 * use nothing but its parameters.
 */
export const classifyPixels = (rgba: ArrayLike<number>): "drawing" | "photo" => {
    // Colours to 4 bits a channel; a drawing's pixels pile into a few bins
    // (its flat fills), a photo's spread over hundreds.
    const bins = new Map<number, number>();
    let pixels = 0;
    for (let i = 0; i + 3 < rgba.length; i += 4) {
        const key = ((rgba[i] >> 4) << 8) | ((rgba[i + 1] >> 4) << 4) | (rgba[i + 2] >> 4);
        bins.set(key, (bins.get(key) ?? 0) + 1);
        pixels++;
    }
    const counts = [...bins.values()].sort((a, b) => b - a);
    let covered = 0;
    let needed = 0;
    for (const count of counts) {
        covered += count;
        needed++;
        if (covered >= pixels * 0.9) break;
    }
    return needed <= 48 ? "drawing" : "photo";
};
