// Khung theo mùa: ẩn / hiện, hẹn ngày. Dùng chung cho api/frames.js (lọc cho booth) và trang Khung (chữ trên thẻ).
// app_configs key 'frame_hien' = { [bố cục]: { [tên khung]: { an, tu, den } } }; khung không có dòng nào = luôn hiện.
// Ngày 'YYYY-MM-DD' theo giờ Việt Nam, tính cả ngày đầu và ngày cuối.
export const ngayVN = (ms = Date.now()) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);

export function laNgay(s) {
    if (!/^\d{4}-\d\d-\d\d$/.test(String(s))) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // 30/02 thì không khớp lại
}

/** Chỉ giữ khoá có nghĩa. {} = luôn hiện. */
export function gonHien(h) {
    if (!h || typeof h !== 'object') return {};
    if (h.an === true) return { an: true };
    return { ...(laNgay(h.tu) ? { tu: h.tu } : {}), ...(laNgay(h.den) ? { den: h.den } : {}) };
}

/** 'hien' | 'an' (tự tay ẩn) | 'cho' (chưa tới ngày) | 'het' (qua ngày cuối). */
export function trangThaiKhung(h, ngay = ngayVN()) {
    const { an, tu, den } = gonHien(h);
    if (an) return 'an';
    if (tu && ngay < tu) return 'cho';
    if (den && ngay > den) return 'het';
    return 'hien';
}

const ngayNgan = (s) => `${s.slice(8)}/${s.slice(5, 7)}`;
/** Chữ ngắn trên thẻ khung; null = luôn hiện, không cần ghi gì. */
export function nhanKhung(h, ngay = ngayVN()) {
    const { tu, den } = gonHien(h);
    switch (trangThaiKhung(h, ngay)) {
        case 'an': return 'Đang ẩn';
        case 'cho': return `Hiện từ ${ngayNgan(tu)}`;
        case 'het': return `Hết hạn ${ngayNgan(den)}`;
        default: return den ? `Đến hết ${ngayNgan(den)}` : null;
    }
}

/**
 * Các khung khách được thấy hôm nay. `hienCua(khung)` trả { an, tu, den }.
 * giuDotCuoi: hết sạch khung thì giữ đợt vừa hết hạn gần nhất. Khách trả tiền xong mới tới màn chọn khung; để trống thì tấm in
 * ra không có khung. Khung tự tay ẩn hoặc chưa tới ngày thì không bao giờ tự hiện.
 */
export function locKhung(ds, hienCua, { ngay = ngayVN(), giuDotCuoi = true } = {}) {
    const hien = ds.filter((k) => trangThaiKhung(hienCua(k), ngay) === 'hien');
    if (hien.length || !giuDotCuoi) return hien;
    const het = ds.filter((k) => trangThaiKhung(hienCua(k), ngay) === 'het');
    const cuoi = het.map((k) => hienCua(k).den).sort().at(-1);
    return het.filter((k) => hienCua(k).den === cuoi);
}
