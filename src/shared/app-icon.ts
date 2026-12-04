/**
 * Draw This!'s icon: a picture, and its hand-drawn copy taking shape beside it
 * under a pencil. The same artwork as assets/icon.png (see scripts/icons.ts);
 * Drawdy shows it on the sidebar button, and the panel's setup card shows it too.
 */
const ARTWORK = [
    '<defs><linearGradient id="dm-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#232327"/><stop offset="1" stop-color="#151518"/></linearGradient>',
    '<clipPath id="dm-photo"><rect x="72" y="104" width="220" height="176" rx="18"/></clipPath></defs>',
    '<rect width="512" height="512" rx="112" fill="url(#dm-bg)"/>',
    '<rect x="3" y="3" width="506" height="506" rx="109" fill="none" stroke="#33333a" stroke-width="6"/>',
    // The picture: sky, sun, two hills.
    '<g clip-path="url(#dm-photo)"><rect x="72" y="104" width="220" height="176" fill="#7b97e6"/>',
    '<circle cx="232" cy="156" r="24" fill="#f6c453"/>',
    '<path d="M72 250 L140 178 L196 236 L232 206 L292 262 V280 H72 Z" fill="#3f5fb8"/>',
    '<path d="M72 280 V262 C130 244 200 246 292 270 V280 Z" fill="#2c4489"/></g>',
    // Its drawing: the same scene in strokes, hatched, on the board.
    '<g fill="none" stroke="#c5f601" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">',
    '<rect x="208" y="222" width="232" height="186" rx="20" fill="#1c1c20" stroke="#4a4a52" stroke-width="6"/>',
    '<circle cx="352" cy="268" r="20"/>',
    '<path d="M262 362 L296 328 M282 372 L316 338 M302 372 L330 344" stroke-width="6" opacity=".8"/>',
    '<path d="M234 376 L294 312 L346 364 L372 340"/></g>',
    // The pencil, still drawing.
    '<g transform="translate(468 226) rotate(40)"><rect x="-16" y="0" width="32" height="122" rx="6" fill="#f6c453"/>',
    '<rect x="-16" y="0" width="32" height="24" rx="6" fill="#e86a8f"/><rect x="-16" y="18" width="32" height="10" fill="#c9c9d1"/>',
    '<path d="M-16 122 L0 158 L16 122 Z" fill="#f4ede0"/><path d="M-5.5 145.6 L0 158 L5.5 145.6 Z" fill="#c5f601"/></g>',
].join("");

/** The icon as a standalone SVG, `size` pixels square. */
export const appIcon = (size: number): string =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}" aria-hidden="true">${ARTWORK}</svg>`;
