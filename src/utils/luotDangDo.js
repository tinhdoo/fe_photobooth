// LƯỢT DỞ khi trang tải lại (nút "Tải lại" lúc giao diện sập, tự tải lại khi nạp màn lỗi, watchdog mở lại Chrome). Toàn
// bộ phiên chỉ nằm trong bộ nhớ React nên trước đây tải lại là về màn chào: khách đã trả tiền mất lượt, mã đã bị dùng,
// tiền đã nhét không còn trên màn hình. Giờ cất trong localStorage:
//   'dang_tra' — đang ở Thanh toán, đã nhét tiền / đã mở QR / mã đã dùng: mở lại Thanh toán với ĐÚNG mã lượt (sổ tiền
//                mặt backend + đơn QR tiếp tục được tính).
//   'da_tra'   — đã trả đủ, chưa in: mở lại từ màn Chuẩn bị (chụp lại từ đầu, không phải trả lại).
// Xoá khi đã gửi lệnh in (sau đó doanh thu do kho gửi bù lo, không cho chụp in lại miễn phí) và khi về trang chủ.
const KHOA = 'LUOT_DANG_DO';
const HAN_MS = 45 * 60 * 1000;
const TOI_DA_KHOI_PHUC = 2; // khôi phục xong lại sập ngay -> đừng lặp mãi

// Các trường phiên cần để chạy tiếp (không có ảnh / blob).
export const TRUONG_LUOT = ['layout', 'printQuantity', 'printPrice', 'giaLuot', 'captureMode', 'source'];
export const TRUONG_DA_TRA = [
    'luotThanhToan', 'printAttemptId', 'paymentMethod', 'paymentStatus', 'paymentTotal', 'paymentPaidAmount', 'paymentCode', 'paymentCodeValue',
    'paymentCodeApplied', 'paymentCodeId', 'paymentCodeLoyalty', 'cashInserted', 'sepayOrderCode', 'sepayOrderCodes',
    'qrPaid', 'tienThua',
];

export const layTruong = (obj, truong) => {
    const kq = {};
    truong.forEach((k) => { if (obj?.[k] !== undefined) kq[k] = obj[k]; });
    return kq;
};

// `du.ma` = mã lượt thanh toán: ghi lại cùng lượt (vừa khôi phục xong lưu lại) GIỮ số lần đã khôi phục.
export function luuLuotDangDo(du) {
    try {
        let lan = 0;
        try {
            const cu = JSON.parse(localStorage.getItem(KHOA) || 'null');
            if (cu && du.ma && cu.ma === du.ma) lan = cu.lanKhoiPhuc || 0;
        } catch { /* hỏng: đếm lại */ }
        localStorage.setItem(KHOA, JSON.stringify({ ...du, luc: Date.now(), lanKhoiPhuc: lan }));
    } catch {
        // đầy / bị chặn: chạy như cũ
    }
}

export function xoaLuotDangDo() {
    try { localStorage.removeItem(KHOA); } catch { /* bỏ qua */ }
}

/** Mã lượt đang dở (khách đang chụp sau khi trang tải lại) hoặc null. */
export function maLuotDangDo() {
    try { return JSON.parse(localStorage.getItem(KHOA) || 'null')?.ma || null; } catch { return null; }
}

/** Đọc lượt dở còn hạn để khôi phục (tăng đếm số lần khôi phục). Hết hạn / khôi phục quá nhiều lần -> xoá, trả null. */
export function layLuotDeKhoiPhuc() {
    try {
        const v = JSON.parse(localStorage.getItem(KHOA) || 'null');
        if (!v || (v.loai !== 'dang_tra' && v.loai !== 'da_tra' && v.loai !== 'in_them')) { xoaLuotDangDo(); return null; }
        if (Date.now() - (v.luc || 0) > HAN_MS || (v.loai !== 'in_them' && (v.lanKhoiPhuc || 0) >= TOI_DA_KHOI_PHUC)) { xoaLuotDangDo(); return null; }
        localStorage.setItem(KHOA, JSON.stringify({ ...v, lanKhoiPhuc: (v.lanKhoiPhuc || 0) + 1 }));
        return v;
    } catch {
        xoaLuotDangDo();
        return null;
    }
}

export function luuInThem(session, trang) {
    luuLuotDangDo({
        loai: 'in_them', ma: trang.maLan,
        phien: { ...layTruong(session, TRUONG_LUOT), paymentStatus: 'completed',
            paymentCodeLoyalty: session.paymentCodeLoyalty, sessionId: session.sessionId, printedSessionId: session.printedSessionId,
            inThemKhoiPhuc: trang },
    });
}

export function cheDoLuot(step, locked, configured) {
    return step <= 1 ? configured : locked ?? configured;
}

export function giuManInThem(trang, isIdleHeld) {
    return trang?.buoc === 'in' || (trang?.buoc === 'tra' && isIdleHeld());
}
