// Lựa chọn ở màn Khung & in, giữ qua nút Quay lại (Edit.jsx ghi vào sessionData.chonKhungIn).
export const GIUA_O = { x: 0.5, y: 0.5 };

// Đổi bố cục thì bỏ hết; tấm nào đã chụp lại hoặc đổi chỗ thì vị trí kéo của tấm đó về giữa ô.
export const docLuaChon = (luu, boCuc, anh) => {
    if (!luu || luu.boCuc !== boCuc) return {};
    return { ...luu, viTri: luu.viTri.map((v, i) => (luu.anh[i] === anh[i] ? v : GIUA_O)) };
};
