// Trang Cài đặt chỉ gửi những ô ĐÃ SỬA so với lúc tải trang. Trước 2026-12-18 bấm Lưu là gửi nguyên cả bộ cấu hình: trang mở
// từ sáng (hoặc tải lỗi, đang hiện giá mặc định 60.000) đè mất giá, khung giờ người khác vừa đổi.
export function khoaDaSua(goc, hien) {
    const kq = {};
    if (!goc) return kq;
    Object.keys(hien || {}).forEach((k) => {
        if (String(hien[k] ?? '') !== String(goc[k] ?? '')) kq[k] = hien[k];
    });
    return kq;
}
