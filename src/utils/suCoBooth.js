// Tình trạng máy in + máy ảnh, kiosk gửi kèm nhịp tim khi đang ở màn Chào (cảnh báo về điện thoại, lib/canhBao.js trên cloud).
// Trả { may_in, may_anh }: '' = tốt, chuỗi = lý do lỗi. KHÔNG BIẾT (hỏi chậm, driver không trả lời) thì bỏ hẳn khoá đó, không đoán.
const docJson = async (lay, url, hanMs) => {
    try {
        const res = await lay(url, { cache: 'no-store', signal: AbortSignal.timeout?.(hanMs) });
        return res.ok ? await res.json().catch(() => ({})) : {};
    } catch {
        return null; // không có ai trả lời ở cổng đó
    }
};

export async function docSuCo({ diaChiMayIn, canon, lay = (...a) => fetch(...a) }) {
    const [mayIn, mayAnh] = await Promise.all([
        docJson(lay, diaChiMayIn, 10000),
        canon ? docJson(lay, 'http://localhost:5001/status', 4000) : undefined,
    ]);
    const kq = {};
    const p = mayIn?.printer;
    if (typeof p?.online === 'boolean' && !p.error && p.status !== 'Unknown') kq.may_in = p.online ? '' : String(p.message || 'Không sẵn sàng');
    // Chỉ nhìn `mat`: ở màn Chào live view tắt nên frame_fresh / connected kiểu "có hình" luôn false dù máy ảnh vẫn tốt.
    if (mayAnh === null) kq.may_anh = 'Phần mềm máy ảnh không trả lời';
    else if (typeof mayAnh?.mat === 'boolean') kq.may_anh = mayAnh.mat ? 'Mất kết nối' : '';
    return kq;
}
