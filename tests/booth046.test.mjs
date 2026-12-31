// Booth 0.0.46: lỗi logic rà ra 2026-12-18.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { ghiNhanQR, ghiNhanMotPhan, cacKhoanQR, tongKet } from '../src/utils/chotLuot.js';
import { luuLuotDangDo, xoaLuotDangDo } from '../src/utils/luotDangDo.js';
import { khoaDaSua } from '../src/utils/suaCauHinh.js';
import { thuLai, vuaGioiHan, taiDuAlbum } from '../src/utils/guiAnh.js';

const mem = new Map();
globalThis.localStorage = { setItem: (k, v) => mem.set(k, v), getItem: (k) => mem.get(k) ?? null, removeItem: (k) => mem.delete(k) };
globalThis.__ax = {};
const stubs = {
    axios: 'export default { post: (...a) => globalThis.__ax.post(...a), get: (...a) => globalThis.__ax.get(...a) }',
    '../config/api': 'export const API_URL="",CLOUD_API_URL=""',
    './deviceId': 'export const getDeviceId=()=>1',
    './pricing': 'export const getCurrentPricing=()=>0',
};
const hooks = registerHooks({ resolve: (ten, ctx, next) => (stubs[ten]
    ? { url: `data:text/javascript,${encodeURIComponent(stubs[ten])}`, shortCircuit: true } : next(ten, ctx)) });
const { guiLenhInThem, hanChoIn, lyDoCho } = await import('../src/utils/inThem.js');
const { catLuotCho, guiLaiLuotConKet } = await import('../src/utils/khoDoanhThu.js');
hooks.deregister();

test('chuyển một phần: tính là đã nhận, phần còn lại trả bằng gì cũng được', () => {
    const don = [{ code: 'A', amount: 60000 }, { code: 'B', amount: 30000 }];
    assert.ok(ghiNhanMotPhan(don, 'A', 30000));
    assert.ok(!ghiNhanMotPhan(don, 'A', 30000));
    assert.ok(!ghiNhanMotPhan(don, 'A', undefined));
    assert.deepEqual(cacKhoanQR(don), [{ code: 'A', amount: 30000 }]);
    assert.equal(tongKet(60000, 0, don).tienThua, -30000);
    assert.equal(tongKet(60000, 30000, don).phuongThuc, 'cash+qr');
    ghiNhanQR(don, 'B', 30000);
    assert.equal(tongKet(60000, 0, don).tienThua, 0);
    // bạn thứ hai chuyển vào mã CŨ: đơn A đủ 60k, không cộng hai lần phần 30k
    const don2 = [{ code: 'A', amount: 60000, daNhan: 30000 }];
    assert.ok(ghiNhanQR(don2, 'A', 60000));
    assert.equal(tongKet(60000, 0, don2).qrDaTra, 60000);
    assert.ok(!ghiNhanMotPhan(don2, 'A', 30000));
});

test('in thêm 1-5 tờ, lượt gốc còn in: không báo lỗi khi máy in vẫn chạy', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    for (const [goc, soTo] of [[0, 1], [0, 2], [75, 1], [75, 5]]) {
        const xong = Date.now() + (goc + soTo * 15) * 1000;
        __ax.post = async () => ({ data: { job: { id: 7, status: 'pending' } } });
        __ax.get = async () => ({ data: [{ id: 7, status: Date.now() >= xong ? 'sent' : 'pending' }] });
        let kq = null;
        guiLenhInThem({ maInGoc: 'a', soTo, maLan: 'm' }).then((r) => { kq = r.job.status; }, (e) => { kq = e.message; });
        for (let i = 0; i < 200 && !kq; i += 1) { await new Promise((ok) => setImmediate(ok)); t.mock.timers.tick(2000); }
        assert.equal(kq, 'sent', `goc ${goc}s + ${soTo} to`);
    }
    assert.ok(hanChoIn(5) > hanChoIn(1));
});

test('in thêm lúc máy in hết giấy: kiosk nhận được lý do, không báo lỗi ngay', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const lyDo = [];
    let lan = 0;
    __ax.post = async () => ({ data: { job: { id: 7, status: 'pending' } } });
    __ax.get = async () => { lan += 1; return { data: [{ id: 7, status: lan > 5 ? 'sent' : 'pending', error_message: lan > 1 ? 'Đang chờ máy in: Máy in hết giấy' : null }] }; };
    let kq = null;
    guiLenhInThem({ maInGoc: 'a', soTo: 1, maLan: 'm', baoCho: (s) => lyDo.push(s) }).then(() => { kq = 'ok'; }, (e) => { kq = e.message; });
    for (let i = 0; i < 60 && !kq; i += 1) { await new Promise((ok) => setImmediate(ok)); t.mock.timers.tick(2000); }
    assert.equal(kq, 'ok');
    assert.ok(lyDo.includes('Máy in hết giấy'));
    assert.equal(lyDoCho({ error_message: null }), '');
});

test('gửi bù: mang giờ trả tiền, bỏ qua lượt khách đang chụp', async () => {
    const gui = []; __ax.post = async (u, b) => { gui.push(b); };
    catLuotCho('X', { amount: 60000 }); catLuotCho('Y', { amount: 70000 });
    const truoc = Date.now();
    luuLuotDangDo({ loai: 'da_tra', ma: 'X' });
    await guiLaiLuotConKet();
    assert.deepEqual(gui.map((b) => b.session_id), ['Y']);
    assert.ok(Math.abs(gui[0].chup_luc - truoc) < 1000);
    xoaLuotDangDo(); // lượt kết thúc mà chưa lưu được -> lần mở sau gửi
    await guiLaiLuotConKet();
    assert.deepEqual(gui.map((b) => b.session_id), ['Y', 'X']);
});

test('Cài đặt chỉ gửi ô đã sửa; chưa tải được thì không gửi gì', () => {
    const goc = { price: 70000, countdown: 5, hidden_booths: ['A'], ghi_chu: null };
    assert.deepEqual(khoaDaSua(goc, { ...goc, price: '70000', countdown: '8', ghi_chu: '' }), { countdown: '8' });
    assert.deepEqual(khoaDaSua(null, { price: '60000' }), {});
});

test('thử lại: lỗi mạng thì thử, bị từ chối hẳn thì thôi, quá hạn thì thôi', async () => {
    let lan = 0;
    assert.equal(await thuLai(async () => { lan += 1; if (lan < 3) throw Error('mang'); return lan; }, { cho: [1, 1] }), 3);
    lan = 0;
    await assert.rejects(thuLai(async () => { lan += 1; throw Object.assign(Error('to qua'), { response: { status: 413 } }); }, { cho: [1, 1] }));
    assert.equal(lan, 1);
    lan = 0;
    await assert.rejects(thuLai(async () => { lan += 1; await new Promise((ok) => setTimeout(ok, 20)); throw Error('x'); }, { cho: [1], hanMs: 5 }));
    assert.equal(lan, 1);
    const nho = new Blob(['x'], { type: 'image/jpeg' });
    assert.equal(await vuaGioiHan(nho), nho);
    const video = new Blob([new Uint8Array(5e6)], { type: 'video/webm' });
    assert.equal(await vuaGioiHan(video), video);
});

test('album: mạng rớt lâu hơn mấy lần thử đầu thì vẫn tải đủ ảnh; chỉ gửi khi có gì mới', async () => {
    console.error = () => {};
    const o = [null, null, null]; let mang = false; let vong = 0; const daGui = [];
    const viec = (them = {}) => ({
        taiThieu: async () => { vong += 1; if (vong === 3) mang = true; if (mang) o.forEach((x, i) => { o[i] ??= `u${i}`; }); },
        conThieu: () => o.some((x) => !x),
        dau: () => JSON.stringify(o),
        gui: async () => { if (!mang) throw Error('mang'); daGui.push([...o]); },
        cho: [1, 1, 1, 1, 1], ...them,
    });
    assert.equal(await taiDuAlbum(viec()), true);
    assert.deepEqual([vong, daGui], [3, [['u0', 'u1', 'u2']]]);
    // Mạng tốt ngay từ đầu: đúng một vòng, một lần gửi.
    o.fill(null); vong = 0; mang = true; daGui.length = 0;
    assert.equal(await taiDuAlbum(viec()), true);
    assert.deepEqual([vong, daGui.length], [1, 1]);
    // Ảnh lên hết mà gắn vào album mãi không được: báo false để resetSession gửi lần cuối.
    o.fill(null); vong = 0;
    assert.equal(await taiDuAlbum(viec({ gui: async () => { throw Error('500'); } })), false);
    assert.equal(vong, 1); // không tải lại ảnh đã lên
});
