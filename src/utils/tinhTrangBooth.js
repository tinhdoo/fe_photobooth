// Một dòng tình trạng booth cho trang quản lý, từ nhịp tim gần nhất + tình trạng máy in / máy ảnh gửi kèm (booth >= 0.0.48).
// Im quá 3 phút chỉ ghi "Lần cuối ...": kiosk tới 0.0.47 tự ngừng nhịp tim khi 1 giờ không ai chạm, chưa chắc là mất kết nối.
const MOI_MS = 3 * 60000;
const VN = { timeZone: 'Asia/Ho_Chi_Minh' };

export function tinhTrangBooth(may, bayGio = Date.now()) {
    const luc = may?.last_active ? new Date(may.last_active).getTime() : NaN;
    if (!Number.isFinite(luc)) return { mau: 'xam', chu: 'Chưa hoạt động' };
    if (bayGio - luc < MOI_MS) {
        const b = may.booth && Math.abs(new Date(may.booth.luc).getTime() - luc) < MOI_MS ? may.booth : {};
        const loi = [b.may_in && `Máy in: ${b.may_in}`, b.may_anh && `Máy ảnh: ${b.may_anh}`].filter(Boolean);
        if (loi.length) return { mau: 'do', chu: loi.join(' · ') };
        return { mau: 'xanh', chu: b.nghi ? 'Đang chạy, màn hình nghỉ' : 'Đang chạy' };
    }
    const gio = new Date(luc).toLocaleTimeString('vi-VN', { ...VN, hour: '2-digit', minute: '2-digit' });
    const ngay = (t) => new Date(t).toLocaleDateString('vi-VN', { ...VN, day: '2-digit', month: '2-digit' }).replace('-', '/');
    return { mau: 'xam', chu: `Lần cuối ${gio}${ngay(luc) === ngay(bayGio) ? '' : ` ${ngay(luc)}`}` };
}
