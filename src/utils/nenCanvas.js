// Nén canvas thành file ảnh trong worker. canvas.toBlob() ở luồng giao diện chỉ chạy lúc trình duyệt rảnh: màn đang có vòng xoay /
// hiệu ứng thì nó xếp hàng rất lâu (đo 25/12 trên máy dev: ảnh 3000x2000 mất 1,7-4,2 s, tờ in PNG 7,2 s; trong worker 0,2 và 0,4 s).
import { taoGoi } from './goiWorker.js';
import { doiMauCanvas } from './locMau.js';
import { thuNho } from './thuNho.js';

const goi = taoGoi(() => new Worker(new URL('./nenCanvas.worker.js', import.meta.url), { type: 'module' }), 20000);
let hong = false; // worker hỏng một lần thì làm ở luồng giao diện tới lần tải lại trang, không chờ hết hạn lần nữa
const trongWorker = async (du, chuyen) => {
    if (hong) throw new Error('worker đã hỏng');
    try {
        return await goi(du, chuyen);
    } catch (e) {
        hong = !!e.workerHong;
        console.warn('[nenCanvas] Worker lỗi, làm ở luồng giao diện:', e.message);
        throw e;
    }
};

/** canvas -> { blob, xem: [{ canh, blob }] }; `xem` = cạnh dài các bản nhỏ cần làm kèm. Worker không chạy được thì nén kiểu cũ, không
 *  có bản nhỏ. */
export async function nenCanvas(canvas, type = 'image/jpeg', quality, xem = []) {
    try {
        const bmp = await createImageBitmap(canvas);
        const kq = await trongWorker({ viec: 'nen', bmp, type, quality, xem }, [bmp]);
        return { blob: kq.blob, xem: kq.xem };
    } catch {
        const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type, quality }) : await new Promise((ok) => { canvas.toBlob(ok, type, quality); });
        return { blob, xem: [] };
    }
}

const taiAnh = (url) => new Promise((ok, loi) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => ok(img);
    img.onerror = () => loi(new Error('Không tải được ảnh'));
    img.src = url;
});

/** Bản nhỏ (cạnh dài `canh`) của ảnh ở `url`, đổi màu theo filter `mau` -> Blob. */
export async function anhDoiMau(url, mau, canh) {
    try {
        return (await trongWorker({ viec: 'doiMau', url, loc: mau.id, canh })).blob;
    } catch {
        const c = thuNho(await taiAnh(url), canh);
        doiMauCanvas(c, mau);
        return c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    }
}
