import test from 'node:test';
import assert from 'node:assert/strict';
import { taoGoi } from '../src/utils/goiWorker.js';

// Worker giả: giữ việc lại để test tự trả lời.
const taoGia = () => {
    const ds = [];
    const tao = () => {
        const w = { viec: [], tat: false, postMessage(d, chuyen) { this.viec.push({ ...d, chuyen }); }, terminate() { this.tat = true; } };
        ds.push(w);
        return w;
    };
    return { ds, tao };
};

test('trả lời về lệch thứ tự vẫn tới đúng người hỏi, bộ nhớ ảnh được chuyển chứ không chép', async () => {
    const { ds, tao } = taoGia();
    const goi = taoGoi(tao, 1000);
    const anh = {};
    const [a, b] = [goi({ x: 1, anh }, [anh]), goi({ x: 2 })];
    assert.equal(ds.length, 1);
    const [va, vb] = ds[0].viec;
    assert.deepEqual(va.chuyen, [anh]);
    ds[0].onmessage({ data: { id: vb.id, kq: 'b' } });
    ds[0].onmessage({ data: { id: va.id, kq: 'a' } });
    assert.equal((await a).kq, 'a');
    assert.equal((await b).kq, 'b');
});

test('worker báo lỗi một việc: chỉ việc đó lỗi', async () => {
    const { ds, tao } = taoGia();
    const goi = taoGoi(tao, 1000);
    const [a, b] = [goi({}), goi({})];
    ds[0].onmessage({ data: { id: ds[0].viec[0].id, loi: 'ảnh hỏng' } });
    ds[0].onmessage({ data: { id: ds[0].viec[1].id, kq: 1 } });
    await assert.rejects(a, /ảnh hỏng/);
    assert.equal((await b).kq, 1);
});

test('worker chết: mọi việc đang chờ báo lỗi ngay, lần gọi sau dùng worker mới', async () => {
    const { ds, tao } = taoGia();
    const goi = taoGoi(tao, 1000);
    const cu = [goi({}), goi({})];
    ds[0].onerror({ message: 'x' });
    assert.ok(ds[0].tat);
    await Promise.all(cu.map((p) => assert.rejects(p)));
    const moi = goi({});
    ds[1].onmessage({ data: { id: ds[1].viec[0].id, kq: 'ok' } });
    assert.equal((await moi).kq, 'ok');
});

test('worker không trả lời: quá hạn thì báo lỗi và tắt worker đó (nó còn kẹt thì việc sau cũng kẹt theo)', async () => {
    const { ds, tao } = taoGia();
    const goi = taoGoi(tao, 20);
    await assert.rejects(goi({}), (e) => /quá giờ/.test(e.message) && e.workerHong);
    assert.ok(ds[0].tat);
    const sau = goi({});
    ds[1].onmessage({ data: { id: ds[1].viec[0].id, kq: 'ok' } });
    assert.equal((await sau).kq, 'ok');
});

test('rảnh một lúc thì tắt worker để trả bộ nhớ cho máy, lần gọi sau tạo lại; đang có việc thì không tắt', async () => {
    const { ds, tao } = taoGia();
    const goi = taoGoi(tao, 1000, 30);
    const nghi = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
    const a = goi({});
    ds[0].onmessage({ data: { id: ds[0].viec[0].id, kq: 'a' } });
    await a;
    const b = goi({}); // gọi tiếp trước khi hết hạn rảnh, việc này lâu hơn hạn rảnh
    await nghi(60);
    assert.equal(ds[0].tat, false);
    ds[0].onmessage({ data: { id: ds[0].viec[1].id, kq: 'b' } });
    assert.equal((await b).kq, 'b');
    await nghi(60);
    assert.equal(ds[0].tat, true);
    const moi = goi({});
    ds[1].onmessage({ data: { id: ds[1].viec[0].id, kq: 'c' } });
    assert.equal((await moi).kq, 'c');
});

test('phân biệt worker hỏng với một ảnh hỏng (ảnh hỏng thì ảnh sau vẫn dùng worker)', async () => {
    const { ds, tao } = taoGia();
    const goi = taoGoi(tao, 1000);
    const [a, b] = [goi({}), goi({})];
    ds[0].onmessage({ data: { id: ds[0].viec[0].id, loi: 'ảnh hỏng' } });
    await assert.rejects(a, (e) => !e.workerHong);
    ds[0].onerror({});
    await assert.rejects(b, (e) => e.workerHong);
});

test('nén ảnh: có worker thì nén ở worker; worker hỏng thì nén kiểu cũ, khách vẫn có ảnh', async () => {
    let hong = false;
    globalThis.createImageBitmap = async (c) => ({ tu: c });
    globalThis.OffscreenCanvas = class {};
    globalThis.Worker = class {
        postMessage(d) {
            queueMicrotask(() => (hong ? this.onerror({}) : this.onmessage({ data: { id: d.id, blob: `worker ${d.type} ${d.quality}`, xem: d.xem.map((canh) => ({ canh, blob: 'nho' })) } })));
        }
        terminate() {}
    };
    const { nenCanvas } = await import('../src/utils/nenCanvas.js');
    const canvas = { width: 3000, height: 2000, toBlob: (ok, type, q) => ok(`cu ${type} ${q}`) };
    assert.deepEqual(await nenCanvas(canvas, 'image/jpeg', 0.95, [320]), { blob: 'worker image/jpeg 0.95', xem: [{ canh: 320, blob: 'nho' }] });
    hong = true;
    assert.deepEqual(await nenCanvas(canvas, 'image/png'), { blob: 'cu image/png undefined', xem: [] });
    hong = false; // đã hỏng một lần: nén kiểu cũ luôn, không bắt khách chờ hết hạn lần nữa
    assert.deepEqual(await nenCanvas(canvas, 'image/png'), { blob: 'cu image/png undefined', xem: [] });
    // canvas ngoài trang (OffscreenCanvas) không có toBlob
    const ngoaiTrang = { width: 640, height: 427, convertToBlob: async ({ type, quality }) => `cu ${type} ${quality}` };
    assert.deepEqual(await nenCanvas(ngoaiTrang, 'image/jpeg', 0.8), { blob: 'cu image/jpeg 0.8', xem: [] });
});
