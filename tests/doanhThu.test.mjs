// Doanh thu chi tiết: cộng tiền dùng chung, so với kỳ trước, giờ đông khách, bố cục, xuất Excel.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { bang, lamMoi, goi } from './gia/supabase.mjs';
import { chiaTien, tongHop, gopTong } from '../lib/tongDoanhThu.js';
import { mocVN, soSanhKy, kyTruoc, gioDong, xepBoCuc, dongExcel, tomTatConDung, chuKhoangNgay, chuGioDong } from '../src/utils/kyDoanhThu.js';
import * as XLSX from 'xlsx';
import { taoSoExcel } from '../src/utils/soExcel.js';

const { signToken } = await import('../lib/auth.js');
const revenue = (await import('../api/revenue.js')).default;
const admin = { authorization: `Bearer ${signToken({ u: 'sep', r: 'admin', mk: 'mk-sep' })}` };
const im = console.log; console.log = () => {}; test.after(() => { console.log = im; });
beforeEach(lamMoi);
const P = 60000; const NGAY = 864e5;
const vn = (s) => Date.parse(`${s}+07:00`);
const iso = (ms) => new Date(ms).toISOString();

// ---- Bản tính tiền CŨ của trang Doanh thu (chép nguyên từ trước 01/01/2027) làm thước đo: số trên màn hình không được đổi.
const txValue = (tx) => Number(tx.value ?? tx.amount ?? 0) || 0;
const voucherApplied = (tx) => {
    const applied = Number(tx.payment_code_applied || 0); const value = txValue(tx);
    if (applied > 0) return Math.min(applied, value);
    const m = String(tx.payment_method || '').toLowerCase();
    if (!m.includes('code')) return 0;
    const codeVal = Number(tx.payment_code_value || 0);
    return codeVal > 0 ? Math.min(codeVal, value) : value;
};
const realRevenue = (tx) => (tx.loc ? Number(tx.loc_tien) || 0 : Math.max(0, txValue(tx) - voucherApplied(tx)));
function banCu(ds) {
    const map = new Map();
    let thu = 0; let voucher = 0; let soVoucher = 0; let thua = 0; let soThua = 0;
    ds.forEach((tx) => {
        const id = tx.device_id || 'unknown';
        if (!map.has(id)) map.set(id, { device_id: id, total: 0, count: 0, luot: 0, cash: 0, qr: 0, code: 0 });
        const b = map.get(id); const m = String(tx.payment_method || '').toLowerCase();
        const applied = voucherApplied(tx); const real = realRevenue(tx);
        b.code += applied;
        const coQr = m.includes('qr') || m.includes('sepay');
        if (tx.loc) b[tx.loc] += real;
        else if (coQr && m.includes('cash')) { const t = Math.min(Math.max(Number(tx.cash_inserted) || 0, 0), real); b.cash += t; b.qr += real - t; }
        else if (coQr) b.qr += real;
        else if (!m.includes('code') || m.includes('cash')) b.cash += real;
        b.total += real; b.count += 1;
        if (!tx.in_them && !tx.chuyen_thieu) b.luot += 1;
        thu += real; if (applied > 0) { voucher += applied; soVoucher += 1; }
        const t = Number(tx.tien_thua) || 0; if (t > 0) { thua += t; soThua += 1; }
    });
    return { thu, voucher, soVoucher, thua, soThua, gd: ds.length, booth: [...map.values()].sort((a, b) => (a.device_id < b.device_id ? -1 : 1)) };
}
const xep = (t) => ({ ...t, booth: [...t.booth].sort((a, b) => (a.device_id < b.device_id ? -1 : 1)) });

// Ngẫu nhiên có hạt giống: trượt thì chạy lại ra đúng ca đó.
function ngauNhien(hat) { let s = hat; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }
function taoDuLieu(r, bayGio, soNgay, soLuot) {
    bang.photo_sessions = []; bang.payments = [];
    for (let i = 0; i < soLuot; i += 1) {
        const luc = bayGio - r() * soNgay * NGAY; const k = Math.floor(r() * 9); const gia = 50000 + Math.floor(r() * 4) * 10000;
        const may = [`P${1 + Math.floor(r() * 3)}`, null][r() < 0.05 ? 1 : 0];
        const meta = { device_id: may }; let hinh = 'cash';
        if (k === 1) { hinh = 'qr'; } if (k === 2) { hinh = 'code'; meta.payment_code = `M${i}`; meta.payment_code_value = gia; }
        if (k === 3) { hinh = 'code+cash'; meta.payment_code = `M${i}`; meta.payment_code_value = 30000; meta.payment_code_applied = 30000; meta.cash_inserted = gia - 30000; }
        if (k === 4) { hinh = 'cash+qr'; meta.cash_inserted = 20000; } if (k === 5) { meta.cash_inserted = gia + 10000; }
        if (k === 6) { meta.loai = 'in_them'; } if (k === 7) { hinh = 'code'; meta.payment_code = `M${i}`; } if (k === 8) meta.tien_thua = 5000;
        if (hinh.includes('qr')) {
            meta.sepay_order_code = `Q${i}`;
            // Trả tiền trước, lượt lưu sau đó tới 40 phút: có lượt nằm vắt qua mốc cắt.
            const tra = luc - r() * 40 * P; const qr = hinh === 'qr' ? gia : gia - 20000;
            bang.payments.push({ id: i + 1, session_id: `s${i}`, code: `Q${i}`, amount: qr, status: 'paid', paid_at: iso(tra), created_at: iso(tra - 30000), raw_payload: { device_id: may, transfer: { transferAmount: qr + (r() < 0.1 ? 10000 : 0) } } });
        }
        bang.photo_sessions.push({ id: i + 1, uuid: `u${i}`, created_at: iso(luc), payment_method: hinh, amount: gia, status: 'active', layout_id: ['strip_4', 'grid_6', 'grid_2'][Math.floor(r() * 3)], meta_data: meta });
    }
    for (let i = 0; i < 12; i += 1) { // trả QR mà không có lượt; chuyển thiếu rồi bỏ đi
        const luc = bayGio - r() * soNgay * NGAY; const thieu = i % 3 === 0;
        bang.payments.push({ id: 9000 + i, session_id: `x${i}`, code: `X${i}`, amount: 60000, status: thieu ? 'pending' : 'paid', paid_at: thieu ? null : iso(luc), created_at: iso(luc - 60000), raw_payload: { device_id: 'P1', ...(thieu ? { transfers: [{ transferAmount: 20000 }] } : { transfer: { transferAmount: 60000 } }) } });
    }
}
const hoi = async (query) => { const k = await goi(revenue, { method: 'GET', query, headers: admin }); assert.equal(k.status, 200, JSON.stringify(k.body)); return k.body; };

test('tổng thu = tóm tắt phần cũ + phần mới tải, đúng từng đồng với cách tính cũ, ở mốc cắt bất kỳ', async () => {
    const bayGio = vn('2027-01-15T15:00:00');
    for (let hat = 1; hat <= 8; hat += 1) { // 01/01/2027 đã chạy 12 hạt x 3 mốc x 4 hình thức, khớp hết; để ít hơn cho nhanh
        const r = ngauNhien(hat); lamMoi(); taoDuLieu(r, bayGio, 120, 120);
        bang.app_configs = [{ key: 'app', config: { hidden_booths: hat % 3 === 0 ? ['P2'] : [], ...(hat % 4 === 0 ? { revenue_reset_at: iso(bayGio - 100 * NGAY) } : {}) }, updated_at: iso(bayGio) }];
        const cu = banCu((await hoi({})).transactions);
        // Có ca cắt đúng vào giữa lúc trả tiền và lúc lưu lượt.
        const qr = bang.payments.find((p) => p.code.startsWith('Q'));
        for (const moc of [vn('2026-12-01T00:00:00'), bayGio - r() * 110 * NGAY, Date.parse(qr.paid_at) + 1000]) {
            for (const paymentMethod of hat <= 2 ? ['', 'cash', 'qr', 'code'] : ['']) {
                const them = paymentMethod ? { paymentMethod } : {};
                const [moi, tom] = await Promise.all([hoi({ startDate: iso(moc), ...them }), hoi({ endDate: iso(moc - 1), tom_tat: '1', ...them })]);
                assert.equal(tom.transactions, undefined);
                const du = paymentMethod ? banCu((await hoi(them)).transactions) : cu;
                assert.deepEqual(xep(gopTong(tom.tomTat, tongHop(moi.transactions))), du, `hạt ${hat} mốc ${iso(moc)} ${paymentMethod}`);
            }
        }
    }
});

test('gộp tổng khi chưa có phần cũ; mã máy lạ không làm hỏng', () => {
    const t = tongHop([{ value: 60000, payment_method: 'cash', device_id: '__proto__' }, { value: 50000, payment_method: 'qr' }]);
    assert.deepEqual(t.booth.map((b) => [b.device_id, b.total]), [['__proto__', 60000], ['unknown', 50000]]);
    assert.deepEqual(gopTong(null, t), t);
    assert.equal({}.total, undefined);
    assert.deepEqual(chiaTien({ value: 60000, payment_method: 'code+cash', payment_code_applied: 50000 }), { cash: 10000, qr: 0, voucher: 50000, thu: 10000 });
});

const tx = (s, thu = 60000, them = {}) => ({ id: s, used_at: iso(vn(s)), value: thu, payment_method: 'cash', layout_id: 'strip_4', device_id: 'P1', ...them });

test('so với kỳ trước: tới cùng thời điểm, đúng thứ, đúng giờ', () => {
    const bayGio = vn('2027-01-15T15:00:00'); // thứ Sáu
    const ds = [
        tx('2027-01-15T10:00:00'), tx('2027-01-15T14:00:00'),                       // hôm nay 2
        tx('2027-01-08T10:00:00'), tx('2027-01-08T16:00:00'),                       // thứ Sáu trước: 1 trước 15h, 1 sau
        tx('2027-01-12T10:00:00'), tx('2027-01-05T10:00:00'), tx('2027-01-09T10:00:00'),
        tx('2026-12-10T10:00:00'), tx('2026-12-15T14:59:00'), tx('2026-12-15T15:01:00'), tx('2026-12-31T23:00:00'),
    ];
    const k = soSanhKy(ds, bayGio, null);
    assert.deepEqual([k.ngay.thu, k.ngay.luot, k.ngay.truoc], [120000, 2, 60000]);
    assert.deepEqual([k.tuan.thu, k.tuan.truoc], [180000, 120000]);   // tuần trước tới 15h thứ Sáu: 5/1 + 8/1 10h
    assert.deepEqual([k.thang.thu, k.thang.truoc], [7 * 60000, 2 * 60000]); // tháng trước tới 15h ngày 15
    assert.equal(k.ngay.phanTram, 100);
    assert.equal(k.tuan.phanTram, 50);
});

test('so sánh: xoá doanh thu giữa chừng hoặc kỳ trước bằng 0 thì không so', () => {
    const bayGio = vn('2027-01-15T15:00:00');
    const ds = [tx('2027-01-15T10:00:00'), tx('2027-01-08T10:00:00'), tx('2026-12-10T10:00:00')];
    const k = soSanhKy(ds, bayGio, iso(vn('2026-12-05T00:00:00')));
    assert.equal(k.thang.phanTram, null);
    assert.equal(k.ngay.phanTram, 0);
    assert.equal(soSanhKy([tx('2027-01-15T10:00:00')], bayGio, null).ngay.phanTram, null);
});

test('tháng trước ngắn hơn: ngày 30/3 so với cả tháng 2, không lấn sang tháng 3', () => {
    const k = soSanhKy([tx('2027-03-30T09:00:00'), tx('2027-02-28T22:00:00'), tx('2027-03-01T08:00:00')], vn('2027-03-30T10:00:00'), null);
    assert.deepEqual([k.thang.thu, k.thang.truoc], [120000, 60000]);
});

test('mốc tải mặc định = đầu tháng trước, luôn đủ 28 ngày', () => {
    assert.equal(mocVN(vn('2027-01-01T00:30:00')).thangTruoc, vn('2026-12-01T00:00:00'));
    assert.equal(mocVN(vn('2027-03-01T10:00:00')).thangTruoc, vn('2027-02-01T00:00:00'));
    for (let t = vn('2027-01-01T12:00:00'); t < vn('2028-03-05T00:00:00'); t += NGAY) assert.ok(mocVN(t).ngay - mocVN(t).thangTruoc >= 28 * NGAY, iso(t));
});

test('kỳ liền trước của khoảng đang lọc', () => {
    const bayGio = vn('2027-01-15T15:00:00');
    const k = (a, b) => { const t = kyTruoc({ start: new Date(vn(a)), end: new Date(vn(b)) }, a.startsWith('2027-02') ? vn('2027-03-02T10:00:00') : bayGio); return [iso(t.start), iso(t.end), t.nhan]; };
    // tròn tháng -> so với tháng liền trước (30 ngày so với 31 ngày vẫn là "tháng trước")
    assert.deepEqual(k('2026-12-01T00:00:00', '2026-12-31T23:59:59.999'), [iso(vn('2026-11-01T00:00:00')), iso(vn('2026-12-01T00:00:00') - 1), 'tháng 11']);
    assert.deepEqual(k('2027-02-01T00:00:00', '2027-02-28T23:59:59.999').slice(2), ['tháng 1']);
    assert.deepEqual(k('2027-01-04T00:00:00', '2027-01-10T23:59:59.999'), [iso(vn('2026-12-28T00:00:00')), iso(vn('2027-01-04T00:00:00') - 1), '7 ngày trước đó']);
    assert.deepEqual(k('2026-12-20T00:00:00', '2026-12-29T23:59:59.999'), [iso(vn('2026-12-10T00:00:00')), iso(vn('2026-12-20T00:00:00') - 1), '10 ngày trước đó']);
    // dưới một tuần: lùi đúng 7 ngày để cùng thứ (cuối tuần đông hơn ngày thường), giữ nguyên khung giờ đang lọc
    assert.deepEqual(k('2027-01-09T00:00:00', '2027-01-10T23:59:59.999'), [iso(vn('2027-01-02T00:00:00')), iso(vn('2027-01-04T00:00:00') - 1), 'cùng ngày tuần trước']);
    assert.deepEqual(k('2027-01-09T14:00:00', '2027-01-09T17:59:59.999').slice(0, 2), [iso(vn('2027-01-02T14:00:00')), iso(vn('2027-01-02T18:00:00') - 1)]);
    // khoảng chưa kết thúc: chỉ so phần đã qua
    assert.deepEqual(k('2027-01-14T00:00:00', '2027-01-15T23:59:59.999').slice(0, 2), [iso(vn('2027-01-07T00:00:00')), iso(vn('2027-01-08T15:00:00'))]);
    assert.deepEqual(k('2027-01-01T00:00:00', '2027-01-31T23:59:59.999'), [iso(vn('2026-12-01T00:00:00')), iso(vn('2026-12-15T15:00:00')), 'tháng 12']);
    assert.equal(kyTruoc({ start: new Date(bayGio + NGAY), end: new Date(bayGio + 2 * NGAY) }, bayGio), null);
});

test('giờ đông khách: trung bình mỗi thứ, không tính in thêm / chuyển thiếu', () => {
    const tu = vn('2027-01-04T00:00:00'); const den = vn('2027-01-15T00:00:00'); // T2 4/1 tới hết T5 14/1: T2-T5 hai lần, T6-CN một lần
    const g = gioDong([tx('2027-01-04T14:10:00'), tx('2027-01-04T14:50:00'), tx('2027-01-11T14:10:00'), tx('2027-01-08T20:00:00'), tx('2027-01-08T20:10:00'),
        tx('2027-01-08T20:20:00', 60000, { in_them: true }), tx('2027-01-08T21:20:00', 60000, { chuyen_thieu: true }), tx('2027-01-15T10:00:00')], { tu, den });
    assert.deepEqual([g.gioDau, g.gioCuoi, g.tong], [14, 20, 5]);
    assert.equal(g.o[1][14], 1.5); assert.equal(g.o[5][20], 2); assert.equal(g.o[2][14], 0);
    assert.equal(g.max, 2);
    assert.equal(gioDong([], { tu, den }).tong, 0);
    // Quán vắng thì trung bình ra số lẻ ("0,5 lượt") khó hiểu -> chữ ghi số lượt thật và bao nhiêu tuần.
    assert.equal(chuGioDong(g, { thu: 1, gio: 14 }), 'T2, 14h đến 15h: 3 lượt trong 2 tuần');
    assert.equal(chuGioDong(g, { thu: 5, gio: 20 }), 'T6, 20h đến 21h: 2 lượt');
    assert.equal(chuGioDong(g, { thu: 0, gio: 9 }).startsWith('CN, 9h đến 10h: 0 lượt'), true);
});

test('bố cục: đếm lượt, không tính in thêm, giao dịch không rõ bố cục thì bỏ', () => {
    const ds = [tx('2027-01-04T14:10:00'), tx('2027-01-04T14:11:00'), tx('2027-01-04T14:12:00', 1, { layout_id: 'grid_6' }), tx('2027-01-04T14:13:00', 1, { in_them: true }), tx('2027-01-04T14:14:00', 1, { layout_id: null })];
    assert.deepEqual(xepBoCuc(ds), [{ id: 'strip_4', luot: 2, tiLe: 2 / 3 }, { id: 'grid_6', luot: 1, tiLe: 1 / 3 }]);
});

test('API trả bố cục của từng lượt', async () => {
    bang.photo_sessions = [{ id: 1, uuid: 'u1', created_at: iso(Date.now() - P), payment_method: 'cash', amount: 60000, status: 'active', layout_id: 'grid_6', meta_data: {} }];
    assert.equal((await hoi({})).transactions[0].layout_id, 'grid_6');
});

test('Excel: hai bảng khớp tổng, ngày giờ theo giờ Việt Nam, dòng tổng ở cuối', () => {
    const ds = [tx('2027-01-04T23:30:00'), tx('2027-01-05T00:30:00', 60000, { payment_method: 'qr' }), tx('2027-01-05T09:00:00', 60000, { payment_method: 'code+cash', payment_code_applied: 50000, payment_code: 'ABC', tien_thua: 5000, staff_name: 'Trinh' }),
        tx('2027-01-05T10:00:00', 30000, { in_them: true })];
    const { theoNgay, giaoDich } = dongExcel(ds, { tenBooth: (id) => `Phòng ${id[1]}`, tenBoCuc: () => '4 cuts' });
    assert.deepEqual(theoNgay[0], ['Ngày', 'Lượt chụp', 'In thêm', 'Tiền mặt', 'Chuyển khoản', 'Doanh thu', 'Voucher', 'Khách trả thừa']);
    const ngay = (s) => Date.parse(`${s}T00:00:00Z`) / NGAY + 25569;
    assert.deepEqual(theoNgay[1], [ngay('2027-01-04'), 1, 0, 60000, 0, 60000, 0, 0]);
    assert.deepEqual(theoNgay[2], [ngay('2027-01-05'), 2, 1, 40000, 60000, 100000, 50000, 5000]);
    assert.deepEqual(theoNgay[3], ['Tổng', 3, 1, 100000, 60000, 160000, 50000, 5000]);
    assert.equal(giaoDich.length, 5);
    assert.deepEqual(giaoDich[1].slice(1, 4), ['Phòng 1', 'Lượt chụp', '4 cuts']);
    assert.ok(Math.abs(giaoDich[1][0] - (ngay('2027-01-04') + 23.5 / 24)) < 1e-6);
    assert.deepEqual(giaoDich[3].slice(4), ['Mã + tiền mặt', 60000, 10000, 0, 10000, 50000, 5000, 'ABC', 'Trinh']);
    assert.equal(giaoDich[4][2], 'In thêm');
});

test('bản tóm tắt cũ: dùng lại trong 6 giờ, đổi tháng / ẩn booth / xoá doanh thu thì tải lại', () => {
    const bg = Date.now(); const q = { tuNgay: 'a', method: '', an: ['P2', 'P1'], resetAt: null };
    const t = { tuNgay: 'a', method: '', an: ['P1', 'P2'], resetAt: null, luc: bg - 5 * 3600e3, tong: {} };
    assert.equal(tomTatConDung(t, q, bg), true);
    for (const khac of [{ tuNgay: 'b' }, { method: 'cash' }, { an: [] }, { resetAt: 'x' }]) assert.equal(tomTatConDung(t, { ...q, ...khac }, bg), false, JSON.stringify(khac));
    assert.equal(tomTatConDung({ ...t, luc: bg - 7 * 3600e3 }, q, bg), false);
    assert.equal(tomTatConDung(null, q, bg), false);
});

test('chữ của khoảng đang lọc', () => {
    const c = (a, b) => chuKhoangNgay({ start: new Date(vn(a)), end: new Date(vn(b)) });
    assert.equal(c('2026-12-01T00:00:00', '2026-12-31T23:59:59.999'), '01/12 đến 31/12/2026');
    assert.equal(c('2027-01-05T00:00:00', '2027-01-05T23:59:59.999'), '05/01/2027');
    assert.equal(c('2026-12-30T00:00:00', '2027-01-02T23:59:59.999'), '30/12/2026 đến 02/01/2027');
    assert.equal(c('2027-01-05T14:00:00', '2027-01-05T17:59:59.999'), '14:00 đến 17:59, 05/01/2027');
    assert.equal(c('2027-01-04T14:00:00', '2027-01-05T17:30:59.999'), '14:00 04/01 đến 17:30 05/01/2027');
});

test('file Excel mở lại đọc đúng: số là số, ngày là ngày', () => {
    const wb = taoSoExcel(XLSX, dongExcel([tx('2027-01-04T23:30:00'), tx('2027-01-05T09:00:00', 1250000)], { tenBooth: () => 'Phòng 1', tenBoCuc: () => '4 cuts' }));
    const doc = XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { cellNF: true });
    assert.deepEqual(doc.SheetNames, ['Theo ngày', 'Giao dịch']);
    const [n, g] = doc.SheetNames.map((t) => doc.Sheets[t]);
    assert.deepEqual([n.A2.w, n.F3.v, n.F3.t, n.F3.w, n.A4.v], ['04/01/2027', 1250000, 'n', '1,250,000', 'Tổng']);
    assert.deepEqual([g.A2.w, g.B2.v, g.F3.v], ['04/01/2027 23:30', 'Phòng 1', 1250000]);
});
