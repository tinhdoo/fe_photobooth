// applyBeauty.js — áp làm đẹp lên từng ảnh của khách: preset ở màn Khung & in, chỉnh từng người ở màn Chỉnh ảnh.

import { getFaceLandmarker, MAX_FACES } from '../engine/faceLandmarkerClient.js';
import { banNho, CANH_IN, CANH_LUOI, CANH_O, nhoBanBlob } from '../../utils/banNho.js';
import { taoGoi } from '../../utils/goiWorker.js';
import { nenCanvas } from '../../utils/nenCanvas.js';
import { thuNho } from '../../utils/thuNho.js';
import { buildFaceGeometry, selectFaces } from './geometry.js';
import { renderAIFilter } from './aiPipeline.js';
import { getLookGL } from './lookGL.js';
import { renderEdit } from './renderEdit.js';

export { renderEdit };

/** Làm đẹp đang chạy bằng card đồ hoạ ('gpu') hay đã rơi về canvas CPU ('cpu') — để đo độ mượt từng máy. */
export const duongVe = () => (getLookGL() ? 'gpu' : 'cpu');

/** Lấy các preset thuộc nhóm Beauty từ ai-filters.json. */
export async function loadBeautyPresets() {
    const res = await fetch(`/face-filters/ai-filters.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('Không tải được ai-filters.json');
    const data = await res.json();
    return (Array.isArray(data.filters) ? data.filters : []).filter((f) => f && f.category === 'Beauty');
}

// --- Dùng cho bước Chỉnh ảnh (5.5): dò mặt MỘT lần, xem trước ở cỡ nhỏ, xuất ảnh gốc khi xong. ---

// Khung bao (chuẩn hoá) của một bộ landmark.
const lmBox = (lm) => {
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
    lm.forEach((p) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); });
    return { x0, y0, x1, y1 };
};
const overlap = (a, b) => {
    const iw = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), ih = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (iw <= 0 || ih <= 0) return 0;
    return (iw * ih) / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
};

/**
 * Dò mặt trên ảnh (thường là bản thu nhỏ). Toạ độ chuẩn hoá 0..1 nên dùng lại được cho mọi cỡ ảnh.
 * Bộ dò của MediaPipe nhìn cả ảnh ở độ phân giải thấp -> mặt nhỏ (ảnh nhóm đứng xa, dải nhiều ô) bị sót. Vì vậy
 * dò thêm trên các ô chồng nhau (cạnh = nửa cạnh ngắn của ảnh, chồng 50%), quy toạ độ về cả ảnh rồi bỏ mặt trùng
 * và mặt bị mép ô cắt dở.
 */
export async function detectFacesOn(source, { maxFaces = MAX_FACES } = {}) {
    const w = source.naturalWidth || source.width;
    const h = source.naturalHeight || source.height;
    const landmarker = await getFaceLandmarker({ maxFaces });
    const found = (landmarker.detect(source).faceLandmarks || []).map((lm) => ({ lm, box: lmBox(lm) }));

    const T = Math.round(Math.min(w, h) / 2);
    // Chỉ dò thêm khi đáng ngờ còn sót: chưa thấy ai, hoặc đã có mặt nhỏ (ảnh đông người / đứng xa). Ảnh chân dung
    // mặt to thì bỏ qua (dò theo ô tốn thêm ~0,1 s mỗi ô).
    const shortSide = Math.min(w, h);
    const hasSmall = found.some((f) => Math.min((f.box.x1 - f.box.x0) * w, (f.box.y1 - f.box.y0) * h) < shortSide * 0.2);
    if (T >= 160 && (!found.length || hasSmall)) {
        const tile = document.createElement('canvas');
        tile.width = T;
        tile.height = T;
        const tctx = tile.getContext('2d');
        const step = T / 2;
        const xs = [], ys = [];
        for (let x = 0; x + T < w + step / 2; x += step) xs.push(Math.min(Math.round(x), w - T));
        for (let y = 0; y + T < h + step / 2; y += step) ys.push(Math.min(Math.round(y), h - T));
        const edge = 0.01; // mặt chạm mép ô (không phải mép ảnh) = bị cắt dở -> bỏ, ô kề bên sẽ thấy trọn
        for (const ty of ys) {
            for (const tx of xs) {
                tctx.clearRect(0, 0, T, T);
                tctx.drawImage(source, tx, ty, T, T, 0, 0, T, T);
                for (const raw of landmarker.detect(tile).faceLandmarks || []) {
                    const b = lmBox(raw);
                    const cut = (b.x0 < edge && tx > 0) || (b.y0 < edge && ty > 0)
                        || (b.x1 > 1 - edge && tx + T < w) || (b.y1 > 1 - edge && ty + T < h);
                    if (cut) continue;
                    const lm = raw.map((p) => ({ x: (tx + p.x * T) / w, y: (ty + p.y * T) / h, z: p.z }));
                    const box = lmBox(lm);
                    if (found.some((f) => overlap(f.box, box) > 0.3)) continue;
                    found.push({ lm, box });
                }
            }
        }
    }
    return selectFaces(found
        .map((f) => buildFaceGeometry(f.lm, w / h))
        .filter(Boolean));
}

/** canvas -> objectURL JPEG (null nếu trình duyệt không nén được). */
export async function canvasToObjectUrl(canvas, quality = 0.95) {
    const { blob } = await nenCanvas(canvas, 'image/jpeg', quality);
    return blob && URL.createObjectURL(blob);
}

const taiAnh = (url) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Không tải được ảnh: ${url}`));
    img.src = url;
});

const goiVe = taoGoi(() => new Worker(new URL('./veAnh.worker.js', import.meta.url), { type: 'module' }), 25000, 15000);
let veHong = false; // worker hỏng một lần thì vẽ ở luồng giao diện tới lần tải lại trang, không chờ hết hạn lần nữa

// Vẽ + nén một ảnh lớn trong worker: ở luồng giao diện mỗi ảnh làm màn hình đứng 0,4-1,8 s. Worker không chạy được thì vẽ bằng
// `veTaiCho`. Trả objectURL JPEG, kèm bản nhỏ cỡ `xem` để màn hình hiện (banNho.js); null nếu không nén được.
async function xuat(du, xem, veTaiCho) {
    let kq = null;
    if (!veHong) {
        try {
            kq = await goiVe({ ...du, xem });
        } catch (e) {
            veHong = !!e.workerHong;
            console.warn('[applyBeauty] Vẽ trong worker lỗi, vẽ ở luồng giao diện:', e.message);
        }
    }
    if (!kq) {
        const img = await taiAnh(du.url);
        kq = await nenCanvas(veTaiCho(img, img.naturalWidth, img.naturalHeight), 'image/jpeg', 0.95, xem);
    }
    if (!kq.blob) return null;
    const url = URL.createObjectURL(kq.blob);
    nhoBanBlob(url, kq.xem);
    return url;
}
const XEM = [CANH_LUOI, CANH_O];

/** Ảnh `url` chỉnh theo `edit` (photoEditState.js), ở đúng cỡ của file đó -> objectURL. */
export const xuatAnhChinh = (url, faces, edit, xem = XEM) => xuat({ viec: 'chinh', url, faces, edit }, xem,
    (img, w, h) => renderEdit(img, faces, edit, w, h));

const matCuaAnh = new Map(); // url ảnh -> Promise<mặt>: đổi kiểu làm đẹp không phải dò lại
function doMat(url) {
    if (!matCuaAnh.has(url)) {
        const viec = taiAnh(banNho(url, CANH_LUOI)).then((img) => detectFacesOn(img));
        matCuaAnh.set(url, viec);
        viec.catch(() => matCuaAnh.delete(url));
    }
    return matCuaAnh.get(url);
}

/** Làm đẹp một ảnh theo preset ở cỡ ghép in -> objectURL. Không thấy mặt nào thì chỉ áp màu của preset. */
export async function lamDepBanIn(url, filter) {
    const faces = await doMat(url);
    return xuat({ viec: 'preset', url: banNho(url, CANH_IN), faces, filter }, XEM,
        (image, width, height) => renderAIFilter({ image, faces, filter, width, height }));
}

/** Màu của một preset làm đẹp trên ảnh nhỏ (nút chọn kiểu): không dò mặt nên không phải nạp bộ nhận diện. */
export async function mauPreset(url, filter, canh) {
    const image = thuNho(await taiAnh(banNho(url, canh)), canh);
    return canvasToObjectUrl(renderAIFilter({ image, faces: [], filter, width: image.width, height: image.height }), 0.85);
}
