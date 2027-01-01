// Khung theo mùa: ẩn/hiện, hẹn ngày, đếm lượt khách chọn (api/frames.js) trên Supabase giả.
import test, { beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { bang, kho, tuyChinh, lamMoi, goi } from './gia/supabase.mjs';

const { signToken } = await import('../lib/auth.js');
const frames = (await import('../api/frames.js')).default;
const { trangThaiKhung, nhanKhung } = await import('../lib/khungHien.js');
const admin = { authorization: `Bearer ${signToken({ u: 'sep', r: 'admin', mk: 'mk-sep' })}` };
const nhanVien = { authorization: `Bearer ${signToken({ u: 'nv', r: 'staff' })}` };
beforeEach(() => { lamMoi(); mock.timers.reset(); });
test.after(() => mock.timers.reset());

let dem = 0;
function dat(layout, ...ten) {
    for (const t of ten) {
        dem += 1;
        kho.set(`tomato/frames/${layout}/${t}`, { buf: Buffer.from('x'), luc: new Date(1.7e12 - dem * 1000).toISOString() });
        kho.set(`tomato/frames/${layout}/${t}.config.json`, { buf: Buffer.from('{"boxes":[{"x":1}]}'), luc: new Date(1.7e12 - dem * 1000).toISOString() });
    }
}
const xem = (layout, them = {}) => goi(frames, { method: 'GET', query: { layout, ...them } });
const ten = async (layout, them) => (await xem(layout, them)).body.map((f) => f.name);
const luu = (layout, than, headers = admin) => goi(frames, { query: { layout, resource: 'hien' }, body: than, headers });
const lucVN = (s) => mock.timers.enable({ apis: ['Date'], now: Date.parse(`${s}+07:00`) });
const dong = (k) => (bang.app_configs || []).find((r) => r.key === k)?.config;

test('ẩn khung: booth không thấy, trang quản lý vẫn thấy và biết đang ẩn; hiện lại thì thấy', async () => {
    dat('strip_4', 'a.png', 'b.png', 'c.png');
    assert.equal((await luu('strip_4', { names: ['a.png', 'c.png'], an: true })).status, 200);
    assert.deepEqual(await ten('strip_4'), ['b.png']);
    const ql = (await xem('strip_4', { tat_ca: '1' })).body;
    assert.deepEqual(ql.map((f) => [f.name, Boolean(f.an), f.dang_hien]), [['a.png', true, false], ['b.png', false, true], ['c.png', true, false]]);
    assert.equal((await luu('strip_4', { names: ['a.png'] })).status, 200);
    assert.deepEqual(await ten('strip_4'), ['a.png', 'b.png']);
    assert.deepEqual(dong('frame_hien'), { strip_4: { 'c.png': { an: true } } }); // luôn hiện thì không giữ dòng thừa
    assert.ok(Number(dong('app').frame_revision) > 0); // booth đang mở biết để tải lại
});

test('hẹn ngày: tính theo ngày Việt Nam, cả ngày đầu và ngày cuối', async () => {
    dat('strip_4', 'tet.png', 'thuong.png');
    await luu('strip_4', { names: ['tet.png'], tu: '2027-01-20', den: '2027-02-20' });
    for (const [luc, co] of [['2027-01-19T23:59:00', false], ['2027-01-20T00:01:00', true], ['2027-02-20T23:59:00', true], ['2027-02-21T00:01:00', false]]) {
        lucVN(luc);
        assert.deepEqual(await ten('strip_4'), co ? ['tet.png', 'thuong.png'] : ['thuong.png'], luc);
        assert.equal((await xem('strip_4', { tat_ca: '1' })).body[0].dang_hien, co, luc);
        mock.timers.reset();
    }
});

test('chỉ đặt một đầu: từ ngày / đến ngày', async () => {
    dat('grid_2', 'tu.png', 'den.png', 'thuong.png');
    await luu('grid_2', { names: ['tu.png'], tu: '2027-01-20' });
    await luu('grid_2', { names: ['den.png'], den: '2027-01-20' });
    lucVN('2027-01-10T12:00:00'); assert.deepEqual(await ten('grid_2'), ['den.png', 'thuong.png']); mock.timers.reset();
    lucVN('2027-03-10T12:00:00'); assert.deepEqual(await ten('grid_2'), ['tu.png', 'thuong.png']); mock.timers.reset();
});

// Khách đã trả tiền mà bố cục không còn khung nào thì tấm in ra trống trơn.
test('mọi khung đều hết hạn: giữ lại đợt hết hạn gần nhất; khung tự tay ẩn hoặc chưa tới ngày thì không', async () => {
    dat('strip_4', 'noel.png', 'tet1.png', 'tet2.png', 'an.png', 'he.png');
    await luu('strip_4', { names: ['noel.png'], den: '2026-12-31' });
    await luu('strip_4', { names: ['tet1.png', 'tet2.png'], tu: '2027-01-20', den: '2027-02-20' });
    await luu('strip_4', { names: ['an.png'], an: true });
    await luu('strip_4', { names: ['he.png'], tu: '2027-06-01' });
    lucVN('2027-03-01T12:00:00');
    assert.deepEqual(await ten('strip_4'), ['tet1.png', 'tet2.png']);
    mock.timers.reset();
    // Ảnh thẻ luôn có sẵn "Không khung": hết hạn là hết.
    dat('id_photo_mixed', 'the.png');
    await luu('id_photo_mixed', { names: ['the.png'], den: '2026-12-31' });
    lucVN('2027-03-01T12:00:00');
    assert.deepEqual(await ten('id_photo_mixed'), []);
});

test('chỉ admin sửa được; ngày sai, thiếu tên thì từ chối', async () => {
    dat('strip_4', 'a.png');
    assert.equal((await luu('strip_4', { names: ['a.png'], an: true }, {})).status, 401);
    assert.equal((await luu('strip_4', { names: ['a.png'], an: true }, nhanVien)).status, 403);
    for (const sai of [{ names: [] }, { an: true }, { names: ['a.png'], tu: '20/01/2027' }, { names: ['a.png'], tu: '2027-02-30' }, { names: ['a.png'], tu: '2027-02-01', den: '2027-01-01' }]) {
        assert.equal((await luu('strip_4', sai)).status, 400, JSON.stringify(sai));
    }
    assert.equal((await luu('', { names: ['a.png'], an: true })).status, 400);
    assert.deepEqual(await ten('strip_4'), ['a.png']);
});

test('hai bố cục sửa cùng lúc không mất của nhau', async () => {
    dat('strip_4', 'a.png'); dat('grid_2', 'b.png');
    for (let i = 0; i < 5; i += 1) {
        bang.app_configs = []; tuyChinh.tre = 15;
        const kq = await Promise.all([luu('strip_4', { names: ['a.png'], an: true }), luu('grid_2', { names: ['b.png'], an: true })]);
        assert.deepEqual(kq.map((k) => k.status), [200, 200]);
        assert.deepEqual(Object.keys(dong('frame_hien')).sort(), ['grid_2', 'strip_4'], `lần ${i}`);
    }
});

test('đọc cài đặt hỏng: booth vẫn có khung, trang quản lý báo lỗi', async () => {
    dat('strip_4', 'a.png');
    await luu('strip_4', { names: ['a.png'], an: true });
    tuyChinh.loiBang = (t, m) => t === 'app_configs' && m === 'GET';
    const cu = console.error; console.error = () => {};
    try {
        assert.deepEqual(await ten('strip_4'), ['a.png']);
        assert.equal((await xem('strip_4', { tat_ca: '1' })).status, 500);
    } finally { console.error = cu; }
});

test('xoá khung thì bỏ luôn hẹn ngày: tải lại khung cùng tên là hiện ngay', async () => {
    dat('strip_4', 'a.png', 'b.png');
    await luu('strip_4', { names: ['a.png', 'b.png'], an: true });
    assert.equal((await goi(frames, { method: 'DELETE', query: { layout: 'strip_4', name: 'a.png' }, headers: admin })).status, 200);
    assert.deepEqual(dong('frame_hien'), { strip_4: { 'b.png': { an: true } } });
    dat('strip_4', 'a.png');
    assert.deepEqual(await ten('strip_4'), ['a.png']);
});

test('khung tên gốc có dấu / ngoặc vẫn ẩn được', async () => {
    dat('strip_4', 'Khung (1).png', 'b.png');
    await luu('strip_4', { names: ['Khung (1).png'], an: true });
    assert.deepEqual(await ten('strip_4'), ['b.png']);
});

test('đếm lượt khách chọn khung: theo bố cục + tên, bỏ ?v=, đúng số ngày, hơn 1000 lượt', async () => {
    const url = (l, t) => `https://x.supabase.co/storage/v1/object/public/tomato/frames/${l}/${encodeURI(t)}?v=2026-12-01T00%3A00%3A00`;
    const luot = (ngayTruoc, u, them = {}) => ({ id: bang.photo_sessions.length + 1, created_at: new Date(Date.now() - ngayTruoc * 864e5).toISOString(), meta_data: { frame_url: u, ...them } });
    bang.photo_sessions = [];
    for (let i = 0; i < 1100; i += 1) bang.photo_sessions.push(luot(1 + (i % 20), url('strip_4', 'a.png')));
    bang.photo_sessions.push(luot(2, url('grid_2', 'a.png')), luot(2, url('strip_4', 'Khung (1) đỏ.png')), luot(2, null), luot(2, 'khong phai khung'),
        luot(40, url('strip_4', 'b.png')), { id: 9999, created_at: new Date().toISOString(), meta_data: null });
    const q = { method: 'GET', query: { resource: 'luot', ngay: '30' } };
    assert.equal((await goi(frames, q)).status, 401);
    assert.equal((await goi(frames, { ...q, headers: nhanVien })).status, 403);
    const kq = await goi(frames, { ...q, headers: admin });
    assert.equal(kq.status, 200);
    assert.deepEqual(kq.body, { ngay: 30, luot: { 'strip_4/a.png': 1100, 'grid_2/a.png': 1, 'strip_4/Khung (1) đỏ.png': 1 } });
});

test('chữ trên thẻ khung', () => {
    const n = (h, ngay = '2027-01-10') => nhanKhung(h, ngay);
    assert.equal(n(undefined), null);
    assert.equal(n({ an: true, tu: '2027-01-20' }), 'Đang ẩn');
    assert.equal(n({ tu: '2027-01-20', den: '2027-02-20' }), 'Hiện từ 20/01');
    assert.equal(n({ tu: '2027-01-20', den: '2027-02-20' }, '2027-02-01'), 'Đến hết 20/02');
    assert.equal(n({ den: '2026-12-31' }), 'Hết hạn 31/12');
    assert.equal(n({ tu: '2027-01-01' }), null); // đã bắt đầu, không có ngày kết thúc = như luôn hiện
    assert.equal(trangThaiKhung('rác', '2027-01-10'), 'hien');
});
