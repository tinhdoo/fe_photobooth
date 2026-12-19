// Nén lại ảnh cho vừa giới hạn tải lên (xem guiAnh.js) ngoài luồng giao diện: ảnh 24 MP nén ở luồng chính là màn Kết quả khựng.
self.onmessage = async ({ data }) => {
    const { id, blob, toiDa } = data;
    let bmp = null;
    try {
        bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
        let ra = null;
        // Giữ nguyên cỡ ảnh, hạ chất lượng trước; vẫn to thì mới thu nhỏ.
        let tiLe = 1;
        for (const quality of [0.9, 0.84, 0.84, 0.8, 0.75]) {
            const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * tiLe)), Math.max(1, Math.round(bmp.height * tiLe)));
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(bmp, 0, 0, c.width, c.height);
            ra = await c.convertToBlob({ type: 'image/jpeg', quality });
            if (ra.size <= toiDa) break;
            if (quality <= 0.84) tiLe *= Math.min(0.9, Math.sqrt(toiDa / ra.size) * 0.95);
        }
        self.postMessage({ id, blob: ra.size <= toiDa ? ra : null });
    } catch (e) {
        self.postMessage({ id, loi: String(e?.message || e) });
    } finally {
        bmp?.close();
    }
};
