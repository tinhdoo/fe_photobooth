/** Canvas trống w x h. Trong worker (veAnh.worker.js) không có trang web nên dùng OffscreenCanvas. */
export function taoCanvas(w, h) {
    if (typeof document === 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
}
