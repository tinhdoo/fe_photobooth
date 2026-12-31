// Lật gương ảnh vừa chụp NGOÀI luồng giao diện (xem latAnh.js): tải -> giải mã -> lật -> nén JPEG đều ở đây.
// Canvas để willReadFrequently = vẽ bằng CPU: canvas GPU phải đẩy ảnh 24 MP lên card đồ hoạ rồi đọc ngược về để nén,
// card đang vẽ màn hình nên live view đứng 0,3-1 s mỗi tấm (đo 16/11 trên máy dev, Intel UHD).
// `xem` ([cạnh dài px, ...]) = các bản nhỏ đã lật để màn hình hiện: ảnh Canon 24 MP hiện thẳng làm màn hình khựng 200-400 ms mỗi
// lần, và mỗi ô ảnh nhỏ giải mã nguyên 24 MP. `banIn` = cạnh dài bản để ghép ảnh in / chỉnh ảnh, làm SAU khi đã trả ảnh về
// (không bắt khách chờ thêm mới thấy ảnh).
import { lamBanNho, thuNho } from './thuNho.js';

self.onmessage = async ({ data }) => {
    const { id, url, quality, xem = [], banIn = 0 } = data;
    let bmp = null;
    try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Tải ảnh lỗi HTTP ${res.status}`);
        const blob = await res.blob();
        // from-image: xoay theo EXIF như thẻ <img> (cách lật cũ) -> máy ảnh đặt dọc vẫn ra đúng chiều.
        bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.translate(bmp.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(bmp, 0, 0);
        const banXem = await lamBanNho(c, xem);
        const out = await c.convertToBlob({ type: 'image/jpeg', quality });
        self.postMessage({ id, blob: out, xem: banXem });
        if (banIn && Math.max(c.width, c.height) > banIn) {
            self.postMessage({ id, banIn: await thuNho(c, banIn).convertToBlob({ type: 'image/jpeg', quality }) });
        }
        c.width = 0; // trả ngay 96 MB, không chờ trình duyệt dọn
    } catch (e) {
        self.postMessage({ id, loi: String(e?.message || e) });
    } finally {
        bmp?.close();
    }
};
