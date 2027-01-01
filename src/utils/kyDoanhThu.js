// Số liệu theo thời gian cho trang Doanh thu: so với kỳ trước, giờ đông khách, bố cục, bảng Excel. Hàm thuần, mọi mốc theo giờ
// Việt Nam (UTC+7) bất kể máy đang xem ở múi giờ nào.
import { chiaTien, laLuotChup, realRevenue, tenHinhThuc, txValue } from '../../lib/tongDoanhThu.js';

const GIO = 3600000;
const NGAY = 24 * GIO;
const VN = 7 * GIO;
const luc = (tx) => (tx.used_at ? new Date(tx.used_at).getTime() : NaN);
const vn = (ms) => new Date(ms + VN); // đọc bằng getUTC*
const dauNgay = (ms) => Math.floor((ms + VN) / NGAY) * NGAY - VN;
const dauThang = (ms, lech = 0) => Date.UTC(vn(ms).getUTCFullYear(), vn(ms).getUTCMonth() + lech, 1) - VN;
const tong = (ds, tu, den) => ds.reduce((kq, tx) => {
    const t = luc(tx);
    if (t >= tu && t < den) { kq.thu += realRevenue(tx); if (!tx.chuyen_thieu) kq.luot += 1; }
    return kq;
}, { thu: 0, luot: 0 });

/** Đầu hôm nay / tuần này (thứ Hai) / tháng này / tháng trước. Trang chỉ tải từng giao dịch từ đầu tháng trước. */
export function mocVN(bayGio = Date.now()) {
    const ngay = dauNgay(bayGio);
    return { ngay, tuan: ngay - ((vn(bayGio).getUTCDay() + 6) % 7) * NGAY, thang: dauThang(bayGio), thangTruoc: dauThang(bayGio, -1) };
}

/** % thay đổi; null = không so được (kỳ trước bằng 0, hoặc doanh thu đã bị xoá giữa kỳ trước). */
export function phanTramDoi(nay, truoc, tuTruoc, resetAt) {
    if (!(truoc > 0) || (resetAt && new Date(resetAt).getTime() > tuTruoc)) return null;
    return Math.round(((nay - truoc) / truoc) * 100);
}

/** Hôm nay / tuần này / tháng này, so với cùng thời điểm của kỳ trước (hôm nay so với cùng thứ tuần trước). */
export function soSanhKy(ds, bayGio = Date.now(), resetAt = null) {
    const m = mocVN(bayGio);
    const ky = (tu, tuTruoc) => {
        const nay = tong(ds, tu, Infinity);
        // Tháng trước ngắn hơn (30/3 so với tháng 2): dừng ở cuối tháng trước.
        const truoc = tong(ds, tuTruoc, Math.min(tuTruoc + (bayGio - tu), tu)).thu;
        return { ...nay, truoc, phanTram: phanTramDoi(nay.thu, truoc, tuTruoc, resetAt) };
    };
    return { ngay: ky(m.ngay, m.ngay - 7 * NGAY), tuan: ky(m.tuan, m.tuan - 7 * NGAY), thang: ky(m.thang, m.thangTruoc) };
}

/**
 * Khoảng để so với khoảng đang lọc. Tròn tháng thì so với tháng trước; tới 7 ngày thì lùi đúng 7 ngày cho cùng thứ (cuối tuần đông
 * hơn ngày thường); dài hơn thì lấy bấy nhiêu ngày liền trước. Khoảng chưa qua hết thì chỉ so phần đã qua. Chưa bắt đầu: null.
 */
export function kyTruoc({ start, end }, bayGio = Date.now()) {
    const a = start.getTime();
    const b = end.getTime();
    if (a > bayGio) return null;
    const daQua = Math.min(b, bayGio);
    if (a === dauThang(a) && b === dauThang(a, 1) - 1) {
        const dau = dauThang(a, -1);
        const cuoi = b <= bayGio ? a - 1 : Math.min(dau + (daQua - a), a - 1);
        return { start: new Date(dau), end: new Date(cuoi), nhan: `tháng ${vn(dau).getUTCMonth() + 1}` };
    }
    const soNgay = Math.round((dauNgay(b) - dauNgay(a)) / NGAY) + 1;
    const lui = Math.max(7, soNgay) * NGAY;
    return { start: new Date(a - lui), end: new Date(daQua - lui), nhan: soNgay < 7 ? 'cùng ngày tuần trước' : `${soNgay} ngày trước đó` };
}

/** Lượt chụp trung bình theo thứ (0 = CN) × giờ, trong [tu, den). Chia theo số lần thứ đó xuất hiện trong khoảng. */
export function gioDong(ds, { tu, den }) {
    const soNgay = Array(7).fill(0);
    for (let t = dauNgay(tu); t < den; t += NGAY) soNgay[vn(t).getUTCDay()] += 1;
    const dem = Array.from({ length: 7 }, () => Array(24).fill(0));
    let tongLuot = 0;
    ds.forEach((tx) => {
        const t = luc(tx);
        if (!(t >= tu && t < den) || !laLuotChup(tx)) return;
        dem[vn(t).getUTCDay()][vn(t).getUTCHours()] += 1;
        tongLuot += 1;
    });
    const o = dem.map((gio, thu) => gio.map((n) => (soNgay[thu] ? n / soNgay[thu] : 0)));
    const coKhach = Array.from({ length: 24 }, (_, h) => h).filter((h) => dem.some((gio) => gio[h] > 0));
    return { o, soNgay, tong: tongLuot, max: Math.max(...o.flat()), gioDau: coKhach[0] ?? 0, gioCuoi: coKhach.at(-1) ?? 23 };
}

const TEN_THU = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
/** "T5, 18h đến 19h: 2 lượt trong 4 tuần": số lượt thật, không phải trung bình lẻ kiểu "0,5 lượt". */
export function chuGioDong(g, { thu, gio }) {
    const n = g.soNgay[thu];
    return `${TEN_THU[thu]}, ${gio}h đến ${gio + 1}h: ${Math.round(g.o[thu][gio] * n)} lượt${n > 1 ? ` trong ${n} tuần` : ''}`;
}

/** Bố cục khách chọn, nhiều nhất trước. */
export function xepBoCuc(ds) {
    const dem = new Map();
    ds.forEach((tx) => { if (tx.layout_id && laLuotChup(tx)) dem.set(tx.layout_id, (dem.get(tx.layout_id) || 0) + 1); });
    const het = [...dem.values()].reduce((a, b) => a + b, 0);
    return [...dem].map(([id, luot]) => ({ id, luot, tiLe: luot / het })).sort((a, b) => b.luot - a.luot);
}

// Ngày giờ kiểu số của Excel (ngày 0 = 30/12/1899), theo giờ Việt Nam.
const soExcel = (ms) => (ms + VN) / NGAY + 25569;

/** Hai bảng của file Excel, dòng đầu là tên cột. Cột ngày giờ là số Excel, nơi ghi file đặt định dạng. */
export function dongExcel(ds, { tenBooth, tenBoCuc }) {
    const xep = [...ds].filter((tx) => Number.isFinite(luc(tx))).sort((a, b) => luc(a) - luc(b));
    const ngay = new Map();
    const cot = (tx) => {
        const { cash, qr, voucher, thu } = chiaTien(tx);
        return [laLuotChup(tx) ? 1 : 0, tx.in_them ? 1 : 0, cash, qr, thu, voucher, Number(tx.tien_thua) || 0];
    };
    const tongCong = Array(7).fill(0);
    xep.forEach((tx) => {
        const k = dauNgay(luc(tx));
        if (!ngay.has(k)) ngay.set(k, Array(7).fill(0));
        cot(tx).forEach((v, i) => { ngay.get(k)[i] += v; tongCong[i] += v; });
    });
    return {
        theoNgay: [
            ['Ngày', 'Lượt chụp', 'In thêm', 'Tiền mặt', 'Chuyển khoản', 'Doanh thu', 'Voucher', 'Khách trả thừa'],
            ...[...ngay].map(([k, v]) => [soExcel(k), ...v]),
            ['Tổng', ...tongCong],
        ],
        giaoDich: [
            ['Thời gian', 'Booth', 'Loại', 'Bố cục', 'Hình thức', 'Giá trị', 'Tiền mặt', 'Chuyển khoản', 'Doanh thu', 'Voucher', 'Khách trả thừa', 'Mã / đơn', 'Nhân viên lấy mã'],
            ...xep.map((tx) => {
                const [, , cash, qr, thu, voucher, thua] = cot(tx);
                return [soExcel(luc(tx)), tenBooth(tx.device_id), tx.in_them ? 'In thêm' : tx.chuyen_thieu ? 'Chuyển khoản thiếu' : 'Lượt chụp',
                    tx.layout_id ? tenBoCuc(tx.layout_id) : '', tx.method_label || tenHinhThuc(tx.payment_method), txValue(tx), cash, qr, thu, voucher, thua,
                    [tx.payment_code, tx.sepay_order_code].filter(Boolean).join(', '), tx.staff_name || ''];
            }),
        ],
    };
}

/**
 * Bản tóm tắt phần cũ (trước đầu tháng trước) còn dùng lại được không. Phần đó gần như không đổi nữa nên chỉ hỏi máy chủ lại sau
 * 6 giờ, hoặc khi sang tháng, đổi hình thức lọc, ẩn / hiện booth, xoá doanh thu.
 */
export function tomTatConDung(t, { tuNgay, method, an, resetAt }, bayGio = Date.now()) {
    const nhu = (ds) => [...(ds || [])].sort().join('|');
    return Boolean(t?.tong) && t.tuNgay === tuNgay && t.method === method && bayGio - t.luc < 6 * GIO
        && nhu(t.an) === nhu(an) && (t.resetAt || null) === (resetAt || null);
}

/** "01/12" */
export const ngayThang = (ms) => `${String(vn(ms).getUTCDate()).padStart(2, '0')}/${String(vn(ms).getUTCMonth() + 1).padStart(2, '0')}`;

/** "01/12 đến 31/12/2026", có giờ khi đang lọc theo giờ. */
export function chuKhoangNgay({ start, end }) {
    const h = (n) => String(n).padStart(2, '0');
    const a = vn(start.getTime());
    const b = vn(end.getTime());
    const ngay = (d, coNam) => `${ngayThang(d.getTime() - VN)}${coNam ? `/${d.getUTCFullYear()}` : ''}`;
    const gio = (d) => `${h(d.getUTCHours())}:${h(d.getUTCMinutes())}`;
    const caNgay = gio(a) === '00:00' && gio(b) === '23:59';
    const cungNgay = dauNgay(start.getTime()) === dauNgay(end.getTime());
    if (cungNgay) return caNgay ? ngay(a, true) : `${gio(a)} đến ${gio(b)}, ${ngay(a, true)}`;
    const cungNam = a.getUTCFullYear() === b.getUTCFullYear();
    return `${caNgay ? '' : `${gio(a)} `}${ngay(a, !cungNam)} đến ${caNgay ? '' : `${gio(b)} `}${ngay(b, true)}`;
}
