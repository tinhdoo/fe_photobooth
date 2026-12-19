// Chỉ cộng mỗi mã một lần, kể cả khi socket và API về khác thứ tự.
export function ghiNhanQR(orders, code, received) {
    const order = orders.find(d => d.code === code);
    if (!order) return false;
    const amount = Number.isSafeInteger(received) && received >= order.amount ? received : order.amount;
    if (order.paid && amount <= order.amount) return false;
    order.amount = amount;
    order.paid = true;
    return true;
}

// Khách mới chuyển MỘT PHẦN của đơn (chia đôi với bạn): tính luôn phần đó là đã nhận, phần còn lại trả bằng gì cũng được.
// Cloud vẫn giữ đơn 'pending' tới khi đủ; đủ thì ghiNhanQR thay bằng tổng thực nhận.
export function ghiNhanMotPhan(orders, code, daNhan) {
    const order = orders.find(d => d.code === code);
    if (!order || order.paid || !Number.isSafeInteger(daNhan) || daNhan <= (order.daNhan || 0)) return false;
    order.daNhan = daNhan;
    return true;
}

export function cacKhoanQR(orders) {
    return orders.filter(d => d.paid || d.daNhan > 0).map(d => ({ code: d.code, amount: d.paid ? d.amount : d.daNhan }));
}

export function tongKet(price, cashInserted, orders, voucher, fallback) {
    const donDaTra = cacKhoanQR(orders);
    const qrDaTra = donDaTra.reduce((total, d) => total + d.amount, 0);
    const activeVoucherValue = Math.max(0, Math.min(voucher?.value || 0, price - cashInserted - qrDaTra));
    const activeVoucher = activeVoucherValue ? voucher : null;
    const phuongThuc = [activeVoucher && 'code', cashInserted > 0 && 'cash', qrDaTra > 0 && 'qr']
        .filter(Boolean).join('+') || fallback;
    return { cashInserted, donDaTra, qrDaTra, activeVoucherValue, activeVoucher, phuongThuc,
        tienThua: cashInserted + qrDaTra + activeVoucherValue - price };
}

export function mayInSanSang(data) {
    return data?.ready === true;
}

export function mayAnhSanSang(status) {
    return status?.mat === false;
}

export function maDuTien({ voucher, remainingAmount, blocked, processing, pendingBill }) {
    return !!voucher && remainingAmount === 0 && !blocked && !processing && !pendingBill;
}
