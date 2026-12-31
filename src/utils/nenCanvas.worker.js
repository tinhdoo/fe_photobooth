// Nén ảnh và đổi màu bản xem ngoài luồng giao diện (xem nenCanvas.js).
import { lamBanNho, thuNho } from './thuNho.js';
import { LOC_MAU, doiMauCanvas } from './locMau.js';

const VIEC = {
    async nen({ bmp, type, quality, xem }) {
        const c = thuNho(bmp, Infinity);
        bmp.close();
        return { blob: await c.convertToBlob({ type, quality }), xem: await lamBanNho(c, xem) };
    },
    async doiMau({ url, loc, canh }) {
        const bmp = await createImageBitmap(await (await fetch(url)).blob());
        const c = thuNho(bmp, canh);
        bmp.close();
        doiMauCanvas(c, LOC_MAU.find((f) => f.id === loc));
        return { blob: await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 }) };
    },
};

self.onmessage = async ({ data: { id, viec, ...du } }) => {
    try {
        self.postMessage({ id, ...(await VIEC[viec](du)) });
    } catch (e) {
        self.postMessage({ id, loi: String(e?.message || e) });
    }
};
