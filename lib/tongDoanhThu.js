// Cộng tiền của giao dịch. Dùng chung cho trang Doanh thu và api/revenue.js (bản tóm tắt phần cũ, ?tom_tat=1): hai nơi tính hai
// kiểu là "Tổng thu" lệch.

export const txValue = (tx) => Number(tx.value ?? tx.amount ?? 0) || 0;

/** Phần voucher (mã thanh toán) che trong lượt. Voucher KHÔNG tính vào doanh thu. */
export function voucherApplied(tx) {
    const applied = Number(tx.payment_code_applied || 0);
    const value = txValue(tx);
    if (applied > 0) return Math.min(applied, value);
    // Thiếu payment_code_applied: voucher che tối đa bằng mệnh giá mã (mã 50k trên đơn 60k -> che 50k, 10k còn lại là tiền thật).
    const m = String(tx.payment_method || '').toLowerCase();
    if (!m.includes('code')) return 0;
    const codeVal = Number(tx.payment_code_value || 0);
    return codeVal > 0 ? Math.min(codeVal, value) : value; // không có mệnh giá (mã cũ): coi như che hết
}

/** Doanh thu thật = tiền mặt + chuyển khoản. Đang lọc một hình thức: chỉ phần của hình thức đó (API trả loc + loc_tien). */
export const realRevenue = (tx) => (tx.loc ? Number(tx.loc_tien) || 0 : Math.max(0, txValue(tx) - voucherApplied(tx)));

export function chiaTien(tx) {
    const voucher = voucherApplied(tx);
    const thu = realRevenue(tx);
    const m = String(tx.payment_method || '').toLowerCase();
    const coQr = m.includes('qr') || m.includes('sepay');
    let cash = 0;
    let qr = 0;
    if (tx.loc) {
        if (tx.loc === 'cash') cash = thu; else qr = thu;
    } else if (coQr && m.includes('cash')) {
        cash = Math.min(Math.max(Number(tx.cash_inserted) || 0, 0), thu); // phần tiền mặt = số máy đếm được, còn lại là chuyển khoản
        qr = thu - cash;
    } else if (coQr) qr = thu;
    else if (!m.includes('code') || m.includes('cash')) cash = thu;
    return { cash, qr, voucher, thu };
}

/** Lượt chụp mới: in thêm ở màn Kết quả và khoản chuyển thiếu là giao dịch riêng, không phải lượt chụp. */
export const laLuotChup = (tx) => !tx.in_them && !tx.chuyen_thieu;

const TONG = ['thu', 'voucher', 'soVoucher', 'thua', 'soThua', 'gd'];
const BOOTH = ['total', 'count', 'luot', 'cash', 'qr', 'code'];
const so0 = (khoa) => Object.fromEntries(khoa.map((k) => [k, 0]));
// Booth xếp theo doanh thu, nhiều nhất trước.
const dong = (t, may) => ({ ...t, booth: [...may.values()].sort((a, b) => b.total - a.total) });

export function tongHop(ds) {
    const t = so0(TONG);
    const may = new Map();
    for (const tx of ds || []) {
        const { cash, qr, voucher, thu } = chiaTien(tx);
        const thua = Number(tx.tien_thua) || 0;
        t.thu += thu;
        t.gd += 1;
        if (voucher > 0) { t.voucher += voucher; t.soVoucher += 1; }
        if (thua > 0) { t.thua += thua; t.soThua += 1; }
        const id = tx.device_id || 'unknown';
        if (!may.has(id)) may.set(id, { device_id: id, ...so0(BOOTH) });
        const b = may.get(id);
        b.total += thu;
        b.count += 1;
        if (laLuotChup(tx)) b.luot += 1;
        b.cash += cash;
        b.qr += qr;
        b.code += voucher;
    }
    return dong(t, may);
}

/** Cộng các bản tongHop lại với nhau (bỏ qua bản chưa có). */
export function gopTong(...cac) {
    const t = so0(TONG);
    const may = new Map();
    cac.filter(Boolean).forEach((c) => {
        TONG.forEach((k) => { t[k] += c[k] || 0; });
        (c.booth || []).forEach((b) => {
            if (!may.has(b.device_id)) may.set(b.device_id, { device_id: b.device_id, ...so0(BOOTH) });
            BOOTH.forEach((k) => { may.get(b.device_id)[k] += b[k] || 0; });
        });
    });
    return dong(t, may);
}

export function tenHinhThuc(method) {
    const value = String(method || 'cash').toLowerCase();
    if (value === 'cash') return 'Tiền mặt';
    if (value === 'qr' || value === 'sepay') return 'Chuyển khoản QR';
    if (value === 'code') return 'Mã thanh toán';
    if (value === 'code+cash') return 'Mã + tiền mặt';
    if (value === 'code+qr') return 'Mã + QR';
    if (value === 'cash+qr') return 'Tiền mặt + QR';
    if (value === 'code+cash+qr') return 'Mã + tiền mặt + QR';
    return method || 'Không xác định';
}
