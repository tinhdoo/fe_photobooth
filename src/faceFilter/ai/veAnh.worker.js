// Vẽ ảnh đã chỉnh / preset làm đẹp ở cỡ lớn ngoài luồng giao diện (xem xuat() trong applyBeauty.js).
import { lamBanNho } from '../../utils/thuNho.js';
import { renderAIFilter } from './aiPipeline.js';
import { setLookGLEnabled } from './lookGL.js';
import { quenMask } from './lookStage.js';
import { renderEdit } from './renderEdit.js';

const VE = {
    chinh: ({ faces, edit }, anh) => renderEdit(anh, faces, edit, anh.width, anh.height),
    preset: ({ faces, filter }, image) => renderAIFilter({ image, faces, filter, width: image.width, height: image.height }),
};

// Ảnh cỡ gốc (24 MP, làm cho album) không dùng card đồ hoạ: mỗi ảnh chiếm thêm ~1 GB trên card mà không nhanh hơn CPU (đo 25/12).
const ANH_TO_PX = 8e6;
let tatCard = false;
const chonCard = (anh) => {
    const to = anh.width * anh.height > ANH_TO_PX;
    if (to !== tatCard) setLookGLEnabled(!to);
    tatCard = to;
};

self.onmessage = async ({ data }) => {
    const { id, viec, url, xem } = data;
    try {
        const anh = await createImageBitmap(await (await fetch(url)).blob(), { imageOrientation: 'from-image' });
        chonCard(anh);
        const c = VE[viec](data, anh);
        anh.close();
        quenMask();
        self.postMessage({ id, blob: await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 }), xem: await lamBanNho(c, xem) });
        c.width = 0; // trả ngay bộ nhớ (tới 96 MB), không chờ trình duyệt dọn
    } catch (e) {
        self.postMessage({ id, loi: String(e?.message || e) });
    }
};
