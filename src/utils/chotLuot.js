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

export function tongKet(price, cashInserted, orders, voucher, fallback) {
    const donDaTra = orders.filter(d => d.paid).map(({ code, amount }) => ({ code, amount }));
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
