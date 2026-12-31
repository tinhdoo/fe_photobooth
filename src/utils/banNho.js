// Bản nhỏ của các ảnh trong lượt. Ảnh Canon 24 MP hiện thẳng vào ô vài trăm px thì mỗi tấm Chrome giải mã ~100 MB và khựng cả
// màn hình; đổi filter / hoàn thiện ảnh trên bản 24 MP mất hàng chục giây ở máy 8 GB (đo 25/12). Màn hình lấy bản vừa cỡ
// ô, ghép ảnh in lấy bản CANH_IN, còn ảnh gốc giữ nguyên để tải lên album.
// Trang tải lại sau mỗi lượt nên kho tự sạch; chụp lại thì thuHoiAnh().
export const CANH_O = 320;    // ô nhỏ, nút filter
export const CANH_LUOI = 960; // ô ảnh ở Chọn ảnh, Khung & in
export const CANH_XEM = 1920; // xem to
export const CANH_IN = 3000;  // ghép ảnh in: 3000x2000 dư nét cho mọi bố cục từ 2 ảnh trở lên (xem duNet)

const kho = new Map(); // url ảnh gốc -> { [cạnh dài px]: url bản nhỏ }
const henGoc = new Map(); // url ảnh đã chỉnh cỡ in -> { lam, kq }: cách làm bản cỡ gốc, xem anhChoAlbum

export function nhoBanNho(goc, ban) {
    if (goc) kho.set(goc, { ...kho.get(goc), ...ban });
}

/** Như nhoBanNho nhưng nhận [{ canh, blob }] từ worker. */
export const nhoBanBlob = (goc, ds) => nhoBanNho(goc, Object.fromEntries(ds.map((x) => [x.canh, URL.createObjectURL(x.blob)])));

export const coBanNho = (goc) => kho.has(goc);

/** Bản nhỏ nhất có cạnh dài >= `canh`; không có thì chính ảnh gốc. */
export function banNho(goc, canh) {
    const ban = kho.get(goc);
    const du = ban && Object.keys(ban).map(Number).filter((c) => c >= canh).sort((a, b) => a - b)[0];
    return du ? ban[du] : goc;
}

const thuHoi = (url) => {
    if (typeof url !== 'string' || !url.startsWith('blob:')) return;
    try { URL.revokeObjectURL(url); } catch { /* bỏ qua */ }
};
/** Thu hồi ảnh gốc cùng mọi bản nhỏ của nó. */
export function thuHoiAnh(goc) {
    Object.values(kho.get(goc) || {}).forEach(thuHoi);
    kho.delete(goc);
    henGoc.delete(goc);
    thuHoi(goc);
}

// ---- Ảnh đã chỉnh (màn Chỉnh ảnh) ----
// Bước Chỉnh ảnh chỉ làm bản cỡ CANH_IN để khách không phải chờ. Bản cỡ gốc 24 MP cho album làm sau khi đã in, lúc tải lên, từng
// tấm một: mỗi tấm chiếm ~200 MB, hai tấm một lúc là máy 8 GB hết chỗ.
let duoi = Promise.resolve();

/** Hẹn cách làm bản cỡ gốc cho ảnh `url` (bản cỡ in). */
export const henAnhGoc = (url, lam) => { henGoc.set(url, { lam }); };

/** Ảnh để đưa lên album: bản cỡ gốc (làm một lần rồi nhớ); không hẹn, làm lỗi hoặc quá hạn thì chính `url`. */
export function anhChoAlbum(url, hanMs = 30000) {
    const viec = henGoc.get(url);
    if (!viec) return Promise.resolve(url);
    if (!viec.kq) {
        viec.kq = duoi.then(() => Promise.race([
            Promise.resolve().then(viec.lam).catch((e) => { console.warn('[banNho] Làm ảnh cỡ gốc cho album lỗi, dùng bản cỡ in:', e?.message || e); }),
            new Promise((ok) => { setTimeout(ok, hanMs); }),
        ])).then((goc) => goc || url);
        duoi = viec.kq;
    }
    return viec.kq;
}

/** Vẽ `anh` phủ kín ô w x h (object-fit: cover) mà không phải phóng to = đủ nét cho ô đó. */
export const duNet = (anh, w, h) => Math.max(w / anh.width, h / anh.height) <= 1;
