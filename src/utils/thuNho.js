// Thu nhỏ ảnh / canvas cho cạnh dài còn `canhDai` px (không phóng to). Dùng cả trong worker lẫn luồng giao diện.
// willReadFrequently = vẽ bằng CPU: kết quả sắp bị đọc ra để nén / đổi màu, vẽ bằng card thì phải kéo ngược về (đo 16/11: khựng).
export function thuNho(nguon, canhDai) {
    const w = nguon.naturalWidth || nguon.width;
    const h = nguon.naturalHeight || nguon.height;
    const tiLe = Math.min(1, canhDai / Math.max(w, h));
    const c = new OffscreenCanvas(Math.max(1, Math.round(w * tiLe)), Math.max(1, Math.round(h * tiLe)));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(nguon, 0, 0, c.width, c.height);
    return c;
}

/** Các bản nhỏ của một canvas, thu dần từ bản lớn hơn (đỡ răng cưa hơn thu thẳng) -> [{ canh, blob }]. */
export async function lamBanNho(nguon, cacCanh) {
    const ra = [];
    let c = nguon;
    for (const canh of [...cacCanh].sort((a, b) => b - a)) {
        c = thuNho(c, canh);
        ra.push({ canh, blob: await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 }) });
    }
    return ra;
}
