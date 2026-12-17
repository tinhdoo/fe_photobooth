// Gửi lệnh ngắn cho middleware máy ảnh (start-liveview / stop-liveview) kiểu "bắn rồi quên", nhưng:
//  - có HẠN CHỜ: máy ảnh treo thì middleware có thể giữ lệnh rất lâu (log phòng 1: 40 s tới 78 phút). Không hạn chờ
//    thì mỗi lệnh chiếm một trong 6 kết nối Chrome dành cho localhost:5001 tới khi máy ảnh hồi.
//  - KHÔNG gửi chồng LỆNH LẶP: lệnh cùng địa chỉ còn đang chờ VÀ là lệnh gửi gần nhất thì bỏ qua (màn Chụp gửi
//    start-liveview mỗi 6 s khi đứng hình). Xen giữa có lệnh khác (stop -> start -> stop khi đi qua lại các bước) thì
//    lệnh mới vẫn đi, kẻo live view kẹt bật suốt Chỉnh ảnh / Kết quả.
const dangGui = new Set();
let lenhCuoi = null;

export const guiLenhMayAnh = (url, hanMs = 5000) => {
    if (dangGui.has(url) && lenhCuoi === url) return;
    lenhCuoi = url;
    dangGui.add(url);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const hen = ctrl ? setTimeout(() => ctrl.abort(), hanMs) : null;
    try {
        fetch(url, { cache: 'no-store', signal: ctrl?.signal })
            .catch(() => {})
            .finally(() => { if (hen) clearTimeout(hen); dangGui.delete(url); });
    } catch {
        if (hen) clearTimeout(hen);
        dangGui.delete(url);
    }
};

// Trạng thái máy ảnh qua GET /status. Canon (booth >= 0.0.39) trả { ok, connected, mat, mat_giay }; hợp đồng chung
// Sony/Fuji chỉ có { connected } (không biết mất bao lâu -> matGiay null, nơi gọi tự đếm). Trả { mat, matGiay } hoặc
// null khi không biết (middleware cũ trả chữ "Canon Middleware OK", cổng chết, quá giờ) -> KHÔNG được chặn khách vì null.
export const hoiTrangThaiMayAnh = async (goc, hanMs = 3000) => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const hen = ctrl ? setTimeout(() => ctrl.abort(), hanMs) : null;
    try {
        const res = await fetch(`${goc}/status`, { cache: 'no-store', signal: ctrl?.signal });
        if (!res.ok) return null;
        const data = await res.json().catch(() => null);
        if (!data || typeof data !== 'object') return null;
        if (data.ok === false || data.connected === false || data.phien_mo === false || data.frame_fresh === false) {
            return { mat: true, matGiay: null };
        }
        if (typeof data.mat === 'boolean') return { mat: data.mat, matGiay: Number.isFinite(Number(data.mat_giay)) ? Number(data.mat_giay) : null };
        if (typeof data.connected === 'boolean') return { mat: !data.connected, matGiay: null };
        return null;
    } catch {
        return null;
    } finally {
        if (hen) clearTimeout(hen);
    }
};
