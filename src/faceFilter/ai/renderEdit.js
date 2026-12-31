// renderEdit.js — vẽ một ảnh theo trạng thái chỉnh của khách. Không đụng MediaPipe / trang web nên chạy được cả trong worker.

import { getLookGL } from './lookGL.js';
import { applyLookFaces, healSpots, maDoiTuong } from './lookStage.js';
import { faceLook } from './photoEditState.js';
import { buildSculptPrimitives, hasSculpt } from './sculpt.js';
import { taoCanvas } from './taoCanvas.js';
import { getWarpEngine } from './warpEngine.js';

/**
 * Vẽ trạng thái chỉnh (photoEditState.js: chung + từng người + màu + chấm xoá mụn) lên ảnh ở cỡ width x height
 * -> canvas mới. Thứ tự: xoá mụn -> làm đẹp/trang điểm/màu -> gương mặt (warp kéo theo lớp trang điểm đã vẽ,
 * mask làm đẹp khớp landmark gốc). Toạ độ chuẩn hoá nên cùng `faces` dùng được cho xem trước lẫn ảnh gốc.
 */
export function renderEdit(source, faces, edit, width, height) {
    const canvas = taoCanvas(width, height);
    // Không dùng được card đồ hoạ (lookGL.js) -> làm đẹp bằng canvas, đọc/ghi điểm ảnh liên tục: để canvas ở CPU.
    // Máy chỉ có card "phần mềm" mà để canvas ở card thì mỗi lần đọc lại qua SwiftShader (đo 17/11: chậm ~4 lần).
    const ctx = canvas.getContext('2d', getLookGL() ? undefined : { willReadFrequently: true });
    const spots = edit?.spots || [];
    const draw = (c) => { c.drawImage(source, 0, 0, width, height); healSpots(c.canvas, spots); };
    draw(ctx);
    const looks = faces.map((_, i) => faceLook(edit, i));
    // Nội dung canvas lúc này = ảnh nguồn + chấm xoá mụn -> khoá để dùng lại vùng mặt đã đọc khi chỉ kéo thanh trượt.
    const probeKey = `${maDoiTuong(source)}|${JSON.stringify(spots)}`;
    applyLookFaces(canvas, faces, looks, edit?.color || {}, { restore: draw, probeKey });
    if (faces.length && hasSculpt(looks)) {
        try {
            // Card yếu chứa được ít primitive mỗi lượt (có thể chỉ 4) -> chia theo mặt thành nhiều lượt, để không
            // bỏ rơi âm thầm phần thừa (mất một bên hàm = mặt lệch). Mặt vượt sức chứa một lượt thì cắt nhỏ tiếp.
            const per = faces.map((f, i) => buildSculptPrimitives([f], [looks[i]], width / height));
            const cap = getWarpEngine().maxWarps;
            let batch = [];
            const flush = () => { if (batch.length) warpRegion(canvas, batch); batch = []; };
            per.forEach((list) => {
                if (list.length > cap) {
                    flush();
                    for (let i = 0; i < list.length; i += cap) warpRegion(canvas, list.slice(i, i + cap));
                    return;
                }
                if (batch.length + list.length > cap) flush();
                batch.push(...list);
            });
            flush();
        } catch (e) {
            console.warn('[renderEdit] Không bóp mặt được (WebGL), giữ ảnh chưa bóp:', e);
        }
    }
    return canvas;
}

// Bóp mặt chỉ trên khung bao các vùng ảnh hưởng (ngoài các vòng tròn ảnh không đổi) rồi dán lại: ảnh 6000 px
// không phải đẩy cả ảnh qua card đồ hoạ (cả ảnh ~1,5 s). Primitive đổi sang toạ độ của khung cắt.
// Lỗi (kể cả mất ngữ cảnh WebGL giữa chừng) thì ném ra TRƯỚC khi dán -> ảnh giữ nguyên, không dính ô trống.
function warpRegion(canvas, prims) {
    if (!prims.length) return;
    const W = canvas.width, H = canvas.height;
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    prims.forEach((p) => {
        const r = p.radius * H + 2, x = p.cx * W, y = (1 - p.cy) * H;
        x0 = Math.min(x0, x - r); y0 = Math.min(y0, y - r);
        x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r);
    });
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
    const cw = x1 - x0, ch = y1 - y0;
    if (cw < 2 || ch < 2) return;
    const crop = taoCanvas(cw, ch);
    crop.getContext('2d').drawImage(canvas, x0, y0, cw, ch, 0, 0, cw, ch);
    const k = H / ch; // bán kính / vector kéo tính theo chiều cao ảnh -> theo chiều cao khung cắt
    const local = prims.map((p) => ({
        ...p,
        cx: (p.cx * W - x0) / cw,
        cy: 1 - ((1 - p.cy) * H - y0) / ch,
        radius: p.radius * k,
        dx: (p.dx || 0) * k,
        dy: (p.dy || 0) * k,
    }));
    const eng = getWarpEngine();
    const out = eng.render(crop, cw, ch, local);
    if (eng.gl.isContextLost()) throw new Error('Mất ngữ cảnh WebGL khi bóp mặt');
    canvas.getContext('2d').drawImage(out, 0, 0, cw, ch, x0, y0, cw, ch);
}
