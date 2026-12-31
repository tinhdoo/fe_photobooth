import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { banNho, nhoBanNho, thuHoiAnh, duNet } from '../src/utils/banNho.js';
import { LOC_MAU, doiMau, keHoachLoc } from '../src/utils/locMau.js';

const urlThat = () => URL.createObjectURL(new Blob(['x']));

test('màn hình lấy bản nhỏ nhất mà vẫn đủ nét, không lấy ảnh gốc', () => {
    nhoBanNho('goc-1', { 320: 'o', 960: 'luoi', 1920: 'xem' });
    assert.equal(banNho('goc-1', 320), 'o');
    assert.equal(banNho('goc-1', 500), 'luoi');
    assert.equal(banNho('goc-1', 1280), 'xem');
});

test('không có bản nào đủ cỡ thì dùng ảnh gốc, không phóng bản nhỏ lên', () => {
    nhoBanNho('goc-2', { 320: 'o' });
    assert.equal(banNho('goc-2', 960), 'goc-2');
    assert.equal(banNho('chua-tung-co', 320), 'chua-tung-co');
    assert.equal(banNho(null, 320), null);
});

test('bản để in tới sau được ghi thêm, không mất các bản đã có', () => {
    nhoBanNho('goc-3', { 320: 'o' });
    nhoBanNho('goc-3', { 3000: 'in' });
    assert.equal(banNho('goc-3', 320), 'o');
    assert.equal(banNho('goc-3', 3000), 'in');
});

test('chụp lại: thu hồi ảnh gốc thì các bản nhỏ của nó cũng được thu hồi, ảnh khác giữ nguyên', () => {
    const [goc, nho, khac, nhoKhac] = [urlThat(), urlThat(), urlThat(), urlThat()];
    nhoBanNho(goc, { 320: nho });
    nhoBanNho(khac, { 320: nhoKhac });
    thuHoiAnh(goc);
    assert.equal(resolveObjectURL(goc), undefined);
    assert.equal(resolveObjectURL(nho), undefined);
    assert.ok(resolveObjectURL(khac));
    assert.ok(resolveObjectURL(nhoKhac));
    assert.equal(banNho(goc, 320), goc);
});

test('bản 3000 px đủ nét cho ô thường, ô to hơn ảnh thì báo thiếu để lấy ảnh gốc', () => {
    const ban = { width: 3000, height: 2000 };
    assert.equal(duNet(ban, 850, 1270), true);   // 4 ảnh trên tờ 4x6
    assert.equal(duNet(ban, 1700, 1270), true);  // 2 ảnh trên tờ 4x6
    assert.equal(duNet(ban, 1800, 2700), false); // một ảnh ngang phủ kín tờ dọc
});

// Bản đang chạy ở booth (Edit.jsx trước 0.0.48), chép nguyên để so.
const cu = {
    bw(p) { for (let i = 0; i < p.length; i += 4) { const avg = (p[i] + p[i + 1] + p[i + 2]) / 3; p[i] = p[i + 1] = p[i + 2] = avg; } },
    vintage(p) {
        const buildLut = (pts) => {
            const lut = new Uint8ClampedArray(256);
            for (let i = 0; i < 256; i++) {
                const x = i / 255; let y = pts[pts.length - 1][1];
                for (let k = 0; k < pts.length - 1; k++) {
                    const [x0, y0] = pts[k]; const [x1, y1] = pts[k + 1];
                    if (x >= x0 && x <= x1) { const t = (x - x0) / ((x1 - x0) || 1); y = y0 + (y1 - y0) * t; break; }
                }
                lut[i] = Math.round(y * 255);
            }
            return lut;
        };
        const rL = buildLut([[0, 0.11], [0.42, 0.51], [1, 0.95]]);
        const gL = buildLut([[0, 0], [0.50, 0.48], [1, 1]]);
        const bL = buildLut([[0, 0.22], [0.49, 0.44], [1, 0.80]]);
        for (let i = 0; i < p.length; i += 4) {
            const r = rL[p[i]], g = gL[p[i + 1]], b = bL[p[i + 2]];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            p[i] = lum + (r - lum) * 0.9; p[i + 1] = lum + (g - lum) * 0.9; p[i + 2] = lum + (b - lum) * 0.9;
        }
    },
    sepia(p) {
        for (let i = 0; i < p.length; i += 4) {
            const r = p[i], g = p[i + 1], b = p[i + 2];
            p[i] = 0.393 * r + 0.769 * g + 0.189 * b; p[i + 1] = 0.349 * r + 0.686 * g + 0.168 * b; p[i + 2] = 0.272 * r + 0.534 * g + 0.131 * b;
        }
    },
};
const diemThu = () => {
    const p = new Uint8ClampedArray(4 * 20000);
    let s = 12345;
    for (let i = 0; i < p.length; i += 1) { s = (s * 1103515245 + 12345) & 0x7fffffff; p[i] = i % 4 === 3 ? 255 : (s >> 16) & 255; }
    return p;
};

test('Đen Trắng / Cổ Điển / Sepia ra màu y hệt bản đang chạy', () => {
    for (const id of ['bw', 'vintage', 'sepia']) {
        const a = diemThu(), b = diemThu();
        cu[id](a);
        doiMau(LOC_MAU.find((f) => f.id === id), b);
        assert.deepEqual(b, a, id);
    }
});

test('đổi màu tờ ghép không đụng tới chỗ trong suốt ngoài ô ảnh', () => {
    const p = new Uint8ClampedArray([0, 0, 0, 0, 200, 100, 50, 255]);
    doiMau(LOC_MAU.find((f) => f.id === 'vintage'), p);
    assert.deepEqual([...p.slice(0, 4)], [0, 0, 0, 0]);
    assert.equal(p[7], 255);
});

const natural = { id: 'natural', type: 'beauty', def: { id: 'natural' } };
const korean = { id: 'korean_idol', type: 'beauty', def: { id: 'korean_idol' } };
const locMau = (id) => LOC_MAU.find((f) => f.id === id);

test('Gốc: không làm gì', () => {
    assert.deepEqual(keHoachLoc(locMau('normal'), { lamDep: [natural, korean], daChinhAnh: false }), { lamDep: null, mau: null });
});

test('đã qua bước Chỉnh ảnh: filter màu chỉ đổi màu, không làm đẹp thêm lần nữa', () => {
    const k = keHoachLoc(locMau('bw'), { lamDep: [natural, korean], daChinhAnh: true });
    assert.equal(k.lamDep, null);
    assert.equal(k.mau.id, 'bw');
});

test('chưa qua bước Chỉnh ảnh: filter màu có mịn da nhẹ trước rồi mới đổi màu', () => {
    const k = keHoachLoc(locMau('sepia'), { lamDep: [natural, korean], daChinhAnh: false });
    assert.equal(k.lamDep.id, 'natural');
    assert.equal(k.mau.id, 'sepia');
});

test('filter làm đẹp: chỉ làm đẹp, không đổi màu; kiểu chưa nạp xong thì vẫn đổi màu được', () => {
    assert.deepEqual(keHoachLoc(korean, { lamDep: [natural, korean], daChinhAnh: false }), { lamDep: korean.def, mau: null });
    const k = keHoachLoc(locMau('bw'), { lamDep: [], daChinhAnh: false });
    assert.equal(k.lamDep, null);
    assert.equal(k.mau.id, 'bw');
});

// ---- Bản cỡ gốc cho album ----
const { henAnhGoc, anhChoAlbum } = await import('../src/utils/banNho.js');

test('ảnh đã chỉnh in bằng bản nhỏ, album vẫn nhận bản cỡ gốc; hai ô chung một ảnh chỉ làm một lần', async () => {
    let lan = 0;
    henAnhGoc('in-1', async () => { lan += 1; return 'to-1'; });
    assert.deepEqual(await Promise.all([anhChoAlbum('in-1'), anhChoAlbum('in-1')]), ['to-1', 'to-1']);
    assert.equal(await anhChoAlbum('in-1'), 'to-1'); // tải lại sau khi rớt mạng
    assert.equal(lan, 1);
});

test('ảnh không chỉnh thì album nhận chính nó', async () => {
    assert.equal(await anhChoAlbum('khong-chinh'), 'khong-chinh');
});

test('làm bản cỡ gốc lỗi hoặc không ra gì: album nhận bản cỡ in, không mất ảnh, tấm sau vẫn làm', async () => {
    henAnhGoc('in-2', async () => { throw new Error('hết bộ nhớ'); });
    henAnhGoc('in-3', async () => null);
    henAnhGoc('in-4', async () => 'to-4');
    assert.deepEqual(await Promise.all(['in-2', 'in-3', 'in-4'].map((u) => anhChoAlbum(u))), ['in-2', 'in-3', 'to-4']);
});

test('bản cỡ gốc làm lần lượt từng tấm (mỗi tấm 24 MP, hai tấm một lúc là máy 8 GB hết chỗ)', async () => {
    let dang = 0, nhieuNhat = 0;
    const lam = (ra) => async () => { dang += 1; nhieuNhat = Math.max(nhieuNhat, dang); await new Promise((r) => setTimeout(r, 5)); dang -= 1; return ra; };
    ['a', 'b', 'c'].forEach((x) => henAnhGoc(`in-${x}`, lam(`to-${x}`)));
    assert.deepEqual(await Promise.all(['in-a', 'in-b', 'in-c'].map((u) => anhChoAlbum(u))), ['to-a', 'to-b', 'to-c']);
    assert.equal(nhieuNhat, 1);
});

test('bản cỡ gốc treo: quá hạn thì album nhận bản cỡ in', async () => {
    henAnhGoc('in-treo', () => new Promise(() => {}));
    assert.equal(await anhChoAlbum('in-treo', 20), 'in-treo');
});

// ---- Lật ảnh trong worker ----
test('ảnh vừa chụp: có ngay các bản để hiện, bản để in tới sau; chụp lại rồi mới tới thì bỏ', async () => {
    const viec = [];
    let w;
    globalThis.Worker = class { constructor() { w = this; } postMessage(d) { viec.push(d); } terminate() {} };
    globalThis.OffscreenCanvas = class {};
    globalThis.createImageBitmap = () => {};
    globalThis.window = { location: { href: 'http://localhost:5000/' } };
    const { latGuongAnh } = await import('../src/utils/latAnh.js');
    const chup = async () => {
        const p = latGuongAnh('http://localhost:5001/photos/a.jpg');
        const { id, xem, banIn } = viec.at(-1);
        assert.equal(banIn, 3000);
        w.onmessage({ data: { id, blob: new Blob(['to']), xem: xem.map((canh) => ({ canh, blob: new Blob([`${canh}`]) })) } });
        return { url: await p, id };
    };
    const noiDung = async (u) => resolveObjectURL(u)?.text();

    const a = await chup();
    assert.equal(await noiDung(a.url), 'to');
    assert.equal(await noiDung(banNho(a.url, 320)), '320');
    assert.equal(await noiDung(banNho(a.url, 960)), '960');
    assert.equal(await noiDung(banNho(a.url, 1920)), '1920');
    assert.equal(banNho(a.url, 3000), a.url); // chưa tới: in bằng ảnh gốc
    w.onmessage({ data: { id: a.id, banIn: new Blob(['in']) } });
    assert.equal(await noiDung(banNho(a.url, 3000)), 'in');

    const b = await chup();
    thuHoiAnh(b.url);
    w.onmessage({ data: { id: b.id, banIn: new Blob(['in']) } });
    assert.equal(banNho(b.url, 3000), b.url);
});
