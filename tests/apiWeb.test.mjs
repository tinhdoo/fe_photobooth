// Lỗi logic API rà ra 2026-12-18. Chạy trên Supabase giả (tests/gia/supabase.mjs) với thư viện supabase-js thật.
// API_GOC=<thư mục khác> để chạy cùng bộ test trên bản API cũ.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { bang, kho, tuyChinh, lamMoi, goi } from './gia/supabase.mjs';

const goc = path.resolve(process.env.API_GOC || '.');
const nap = (p) => import(pathToFileURL(path.join(goc, p)).href);
const { signToken } = await nap('lib/auth.js');
const admin = { authorization: `Bearer ${signToken({ u: 'sep', r: 'admin', mk: 'mk-sep' })}` };
const [config, frames, webhook, orders, codes, revenue, sessions] = (await Promise.all(
    ['config', 'frames', 'sepay-webhook', 'sepay-orders', 'codes', 'revenue', 'sessions'].map((t) => nap(`api/${t}.js`)),
)).map((m) => m.default);
const { docLuot, chotLuot } = await nap('lib/rateLimit.js');

const im = console.log; console.log = () => {};
test.after(() => { console.log = im; });
beforeEach(lamMoi);
// Test nào cần R2 thì tự đặt: sót lại là lần dọn ảnh ở test sau gọi ra mạng thật.
beforeEach(() => Object.keys(process.env).filter((k) => k.startsWith('R2_')).forEach((k) => { delete process.env[k]; }));
const luc = (phut) => new Date(Date.now() + phut * 60000).toISOString();
const app = () => bang.app_configs.find((r) => r.key === 'app').config;
const datApp = (c) => { bang.app_configs = [{ key: 'app', config: c, updated_at: luc(-60) }]; };

// ---------------------------------------------------------------- cấu hình
test('lưu cấu hình và tải khung cùng lúc không làm mất thay đổi của nhau', async () => {
    for (let i = 0; i < 8; i += 1) {
        datApp({ price: 70000, price_schedule: '[]' });
        tuyChinh.tre = 15;
        await Promise.all([
            goi(config, { body: { price: 80000 }, headers: admin }),
            ...['a', 'b', 'c'].map((t) => goi(frames, { body: { boxes: [{ x: 1 }] }, query: { layout: 'strip_4', name: `${t}.png`, resource: 'config' }, headers: admin })),
            goi(revenue, { body: { action: 'hide_booth', device_id: 'P9' }, headers: admin }),
        ]);
        assert.equal(app().price, 80000);
        assert.deepEqual(app().hidden_booths, ['P9']);
        assert.ok(app().frame_revision);
    }
});

test('client không ghi đè được khoá do server quản lý (booth đã ẩn hiện lại)', async () => {
    datApp({ price: 70000, hidden_booths: ['P9'], revenue_reset_at: 'x', price_updated_at: 'cu' });
    await goi(config, { body: { countdown: 8, hidden_booths: [], revenue_reset_at: null, price_updated_at: 'gia' }, headers: admin });
    assert.deepEqual(app().hidden_booths, ['P9']);
    assert.equal(app().revenue_reset_at, 'x');
    assert.equal(app().price_updated_at, 'cu');
    assert.equal(app().countdown, 8);
});

test('database lỗi tạm thì báo lỗi, không trả giá mặc định cho booth chép về', async () => {
    datApp({ price: 70000 });
    tuyChinh.loiBang = (t) => t === 'app_configs';
    const kq = await goi(config, { method: 'GET' });
    assert.equal(kq.status, 500);
});

// ---------------------------------------------------------------- khung
const coKhung = () => {
    kho.set('tomato/frames/strip_4/moi.png', { buf: Buffer.from('x'), luc: luc(0) });
    kho.set('tomato/frames/strip_4/cu.png', { buf: Buffer.from('x'), luc: luc(-99) });
    kho.set('tomato/frames/strip_4/cu.png.config.json', { buf: Buffer.from('{"boxes":[{"x":1}]}'), luc: luc(-98) });
};
test('thêm / sửa / xoá khung và sticker đều đòi admin', async () => {
    coKhung();
    const q = { layout: 'strip_4', name: 'cu.png' };
    for (const r of [
        { method: 'DELETE', query: q }, { method: 'DELETE', query: { kind: 'sticker', name: 'a.png' } },
        { query: { ...q, resource: 'config' }, body: { boxes: [{ x: 9 }] } }, { query: { ...q, resource: 'overlay' } },
        { query: { kind: 'sticker' }, body: { action: 'rename' } }, { query: { layout: 'strip_4' } },
    ]) assert.equal((await goi(frames, r)).status, 401, JSON.stringify(r));
    assert.equal(kho.size, 3);
    assert.equal((await goi(frames, { method: 'DELETE', query: q, headers: { authorization: `Bearer ${signToken({ u: 'nv', r: 'staff' })}` } })).status, 403);
    assert.equal((await goi(frames, { method: 'DELETE', query: q, headers: admin })).status, 200);
});

test('booth không nhận khung chưa có ô; admin vẫn thấy', async () => {
    coKhung();
    const booth = await goi(frames, { method: 'GET', query: { layout: 'strip_4' } });
    assert.deepEqual(booth.body.map((f) => f.name), ['cu.png']);
    const ad = await goi(frames, { method: 'GET', query: { layout: 'strip_4', tat_ca: '1' } });
    assert.deepEqual(ad.body.map((f) => [f.name, f.has_config]), [['moi.png', false], ['cu.png', true]]);
    kho.set('tomato/frames/id_photo_mixed/t.png', { buf: Buffer.from('x'), luc: luc(0) });
    assert.equal((await goi(frames, { method: 'GET', query: { layout: 'id_photo_mixed' } })).body.length, 1);
});

test('khung tên có ký tự lạ (đưa thẳng lên storage) mà đã có ô thì booth vẫn thấy', async () => {
    kho.set('tomato/frames/strip_4/khung (1).png', { buf: Buffer.from('x'), luc: luc(0) });
    kho.set('tomato/frames/strip_4/khung _1_.png.config.json', { buf: Buffer.from('{"boxes":[{"x":1}]}'), luc: luc(0) });
    assert.equal((await goi(frames, { method: 'GET', query: { layout: 'strip_4' } })).body.length, 1);
    const o = await goi(frames, { method: 'GET', query: { layout: 'strip_4', name: 'khung (1).png', resource: 'config' } });
    assert.equal(o.body.boxes.length, 1);
});

test('hơn 1000 file trong thư mục khung: khung cũ không bị coi là chưa có ô', async () => {
    for (let i = 0; i < 450; i += 1) for (const d of ['', '.thumb.png', '.config.json']) {
        kho.set(`tomato/frames/grid_2/k${i}.png${d}`, { buf: Buffer.from('{"boxes":[{"x":1}]}'), luc: luc(-i - 1) });
    }
    assert.equal((await goi(frames, { method: 'GET', query: { layout: 'grid_2' } })).body.length, 450);
});

test('đọc ô ảnh: thiếu file thì rỗng, storage lỗi thì báo lỗi chứ không trả rỗng', async () => {
    coKhung();
    const doc = (name) => goi(frames, { method: 'GET', query: { layout: 'strip_4', name, resource: 'config' } });
    assert.deepEqual((await doc('moi.png')).body.boxes, []);
    assert.equal((await doc('cu.png')).body.boxes.length, 1);
    tuyChinh.loiKho = (viec) => viec === 'doc';
    assert.equal((await doc('cu.png')).status, 502);
});

// ---------------------------------------------------------------- chuyển khoản
const don = (amount = 60000, them = {}) => { bang.payments = [{ id: 'p1', code: 'TOMA12345678', amount, status: 'pending', session_id: 'L1', raw_payload: { device_id: 'P1' }, created_at: luc(-1), ...them }]; return bang.payments[0]; };
const ck = (id, so, headers = { 'x-api-key': 'khoa-sepay-test' }) => goi(webhook, { body: { id, transferAmount: so, transferType: 'in', content: 'TOMA12345678', referenceCode: `FT${id}` }, headers });
const hoi = async () => (await goi(orders, { method: 'GET', query: { code: 'TOMA12345678' } })).body;

test('hai bạn chia đôi đơn: booth biết còn thiếu, đủ tổng thì lượt chạy', async () => {
    const p = don();
    await ck(1, 30000);
    assert.equal((await hoi()).status, 'pending');
    assert.equal((await hoi()).da_nhan, 30000);
    await ck(1, 30000); // SePay gửi lại
    assert.equal((await hoi()).da_nhan, 30000);
    await ck(2, 30000);
    assert.deepEqual([(await hoi()).status, (await hoi()).received], ['paid', 60000]);
    assert.ok(p.paid_at);
    assert.equal(p.raw_payload.device_id, 'P1');
});

test('nhiều webhook tới cùng lúc không mất khoản nào', async () => {
    don(); tuyChinh.tre = 10;
    const kq = await Promise.all([1, 2, 3, 4].map((i) => ck(i, 15000)));
    assert.ok(kq.every((k) => k.status === 200));
    assert.equal((await hoi()).received, 60000);
    assert.equal(bang.payments[0].raw_payload.transfers.length, 4);
});

test('đơn đã trả mà có người chuyển nữa: ghi lại, Doanh thu hiện tiền thừa', async () => {
    don();
    await ck(1, 60000); await ck(1, 60000); await ck(2, 60000);
    assert.equal((await hoi()).received, 120000);
    const r = await goi(revenue, { method: 'GET', headers: admin });
    assert.deepEqual([r.body.totalRevenue, r.body.transactions[0].tien_thua], [60000, 60000]);
});

test('đơn ghi theo cách cũ (underpaid, transfer) vẫn cộng tiếp đúng', async () => {
    don(60000, { raw_payload: { device_id: 'P1', underpaid: [{ id: 7, transferAmount: 20000 }] } });
    await ck(8, 40000);
    assert.equal((await hoi()).received, 60000);
    don(60000, { status: 'paid', raw_payload: { transfer: { id: 1, transferAmount: 60000 } } });
    await ck(1, 60000);
    assert.equal((await hoi()).received, 60000);
});

// ---------------------------------------------------------------- mã, giới hạn thử, tích điểm
test('lấy mã: mã hết hạn nằm đầu không làm báo hết kho', async () => {
    bang.payment_codes = [
        ...Array.from({ length: 12 }, (_, i) => ({ id: `cu${i}`, code: `1000${i}`, value: 70000, is_used: false, claimed_by: null, expires_at: luc(-60), created_at: luc(-900 + i) })),
        { id: 'con', code: '222222', value: 70000, is_used: false, claimed_by: null, expires_at: null, created_at: luc(-5) },
    ];
    const kq = await goi(codes, { body: { action: 'claim', value: 70000 }, headers: admin });
    assert.deepEqual([kq.status, kq.body.code?.code], [200, '222222']);
});

test('dò mã song song: không quá 15 lần được thử; mã đúng không bị tính', async () => {
    bang.payment_codes = [{ id: 'a', code: '123456', value: 50000, is_used: false }];
    tuyChinh.tre = 5;
    for (let i = 0; i < 20; i += 1) assert.equal((await goi(codes, { body: { action: 'validate', code: '123456' } })).status, 200);
    const kq = await Promise.all(Array.from({ length: 60 }, (_, i) => goi(codes, { body: { action: 'validate', code: String(900000 + i) } })));
    assert.ok(kq.filter((k) => k.status === 404).length <= 15, `duoc thu ${kq.filter((k) => k.status === 404).length}`);
    for (let i = 0; i < 20; i += 1) await goi(codes, { body: { action: 'validate', code: '999999' } });
    assert.equal((await goi(codes, { body: { action: 'validate', code: '123456' } })).status, 429);
});

test('dò mã song song trúng mã thật: lần trúng cũng phải giành được lượt, không lộ khi đã quá giới hạn', async () => {
    let lo = 0;
    for (let v = 0; v < 12; v += 1) {
        lamMoi(); tuyChinh.tre = 4;
        bang.payment_codes = [{ id: 'a', code: '123456', value: 50000, is_used: false }];
        const kq = await Promise.all(Array.from({ length: 80 }, (_, i) => goi(codes, { body: { action: 'validate', code: i === 60 ? '123456' : String(900000 + i) } })));
        assert.ok(kq.filter((k) => k.status !== 429).length <= 16);
        if (kq[60].status === 200) lo += 1;
    }
    assert.ok(lo < 12, `lan nao cung lo: ${lo}`);
});

test('bảng rate_limits lỗi thì không chặn khách', async () => {
    tuyChinh.loiBang = (t) => t === 'rate_limits';
    bang.payment_codes = [{ id: 'a', code: '123456', value: 50000, is_used: false }];
    const cu = console.error; console.error = () => {};
    assert.equal((await goi(codes, { body: { action: 'validate', code: '123456' } })).status, 200);
    console.error = cu;
});

test('hết cửa sổ khoá thì thử lại được', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL, 'x');
    bang.rate_limits = [{ key: 'k', count: 15, reset_at: luc(5) }];
    const thu = async (sai) => chotLuot(sb, 'k', 15, 60000, sai, await docLuot(sb, 'k'));
    assert.ok(await thu(false) > 0);
    bang.rate_limits[0].reset_at = luc(-1);
    assert.equal(await thu(true), 0);
    assert.equal(bang.rate_limits[0].count, 1);
    assert.equal(await thu(false), 0); // lần đúng không tốn lượt
    assert.equal(bang.rate_limits[0].count, 1);
});

test('một thẻ tích điểm: hai voucher dùng cùng lúc thì chỉ một cái được', async () => {
    const the = { phone: '0905123456', stamps: 10, updated_at: luc(-9), last_stamp_at: luc(-9) };
    const ma = (id, stamps) => ({ id, code: id, value: stamps * 10000, is_used: false, loyalty_phone: the.phone, loyalty_stamps: stamps, expires_at: luc(20) });
    for (let i = 0; i < 12; i += 1) {
        lamMoi(); tuyChinh.tre = 8;
        bang.loyalty_cards = [{ ...the }]; bang.payment_codes = [ma('111111', 10), ma('222222', 10)]; bang.loyalty_log = [];
        const kq = await Promise.all([['111111', 'L1'], ['222222', 'L2']].map(([id, s]) => goi(codes, { body: { action: 'use', id, session_id: s, due: 100000 } })));
        assert.deepEqual(kq.map((k) => k.status).sort(), [200, 400]);
        assert.equal(bang.payment_codes.filter((c) => c.is_used).length, 1);
        assert.equal(bang.loyalty_cards[0].stamps, 0);
    }
    // gửi lại của chính lượt đã dùng vẫn thành công
    const dung = bang.payment_codes.find((c) => c.is_used);
    assert.equal((await goi(codes, { body: { action: 'use', id: dung.id, session_id: dung.used_session_id } })).status, 200);
});

test('database lỗi khi dùng mã: trả 500 có CORS, không văng ra ngoài', async () => {
    tuyChinh.loiBang = (t) => t === 'payment_codes';
    const cu = console.error; console.error = () => {};
    const kq = await goi(codes, { body: { action: 'use', id: 'a' } });
    console.error = cu;
    assert.equal(kq.status, 500);
    assert.equal(kq.headers['Access-Control-Allow-Origin'], '*');
});

test('sai PIN tích điểm 5 lần thì khoá; dò song song không vượt; chưa cài bảng thì không bị khoá oan', async () => {
    const { hashPassword } = await nap('lib/auth.js');
    bang.loyalty_cards = [{ phone: '0905123456', stamps: 10, pin_hash: hashPassword('1234'), updated_at: luc(-9), last_stamp_at: luc(-9) }];
    const doi = (pin) => goi(codes, { body: { action: 'td-doi', phone: '0905123456', pin } });
    for (let i = 0; i < 6; i += 1) assert.equal((await doi('1234')).status, 200);
    tuyChinh.tre = 5;
    const kq = await Promise.all(Array.from({ length: 30 }, (_, i) => doi(String(5000 + i))));
    assert.ok(kq.filter((k) => k.status === 401).length <= 5);
    for (let i = 0; i < 6; i += 1) await doi('9999');
    assert.equal((await doi('1234')).status, 429);
    lamMoi();
    for (let i = 0; i < 8; i += 1) assert.equal((await goi(codes, { body: { action: 'td-doi', phone: '0905000000', pin: '1' } })).status, i < 20 ? 404 : 429);
});

// ---------------------------------------------------------------- doanh thu
const VN = (s) => new Date(`${s}+07:00`).toISOString();
const ngay = (d, them = {}) => goi(revenue, { method: 'GET', headers: admin, query: { startDate: VN(`${d}T00:00:00`), endDate: VN(`${d}T23:59:59`), ...them } });
test('lượt QR trả 23:49, lưu 00:01 chỉ tính một ngày', async () => {
    bang.payments = [{ id: 'p', code: 'TOMA1', session_id: 'L1', amount: 60000, status: 'paid', paid_at: VN('2026-12-17T23:49:00'), created_at: VN('2026-12-17T23:47:00'), raw_payload: {} }];
    bang.photo_sessions = [{ id: 1, uuid: 'L1', amount: 60000, payment_method: 'qr', created_at: VN('2026-12-18T00:01:00'), meta_data: {} }];
    const [a, b] = [await ngay('2026-12-17'), await ngay('2026-12-18')];
    assert.equal(a.body.totalRevenue + b.body.totalRevenue, 60000);
});

test('ngân hàng báo trễ: lượt hôm trước, đơn QR thành đã trả hôm sau, vẫn chỉ tính một ngày', async () => {
    bang.payments = [{ id: 'p', code: 'TOMA1', session_id: 'L1', amount: 60000, status: 'paid', paid_at: VN('2026-12-18T01:10:00'), created_at: VN('2026-12-17T22:00:00'), raw_payload: {} }];
    bang.photo_sessions = [{ id: 1, uuid: 'L1', amount: 60000, payment_method: 'cash', created_at: VN('2026-12-17T22:06:00'), meta_data: { cash_inserted: 60000 } }];
    const [a, b] = [await ngay('2026-12-17'), await ngay('2026-12-18')];
    assert.deepEqual([a.body.totalRevenue, b.body.totalRevenue], [60000, 0]);
    assert.equal(a.body.transactions[0].tien_thua, 60000);
});

test('lọc Tiền mặt gồm lượt trả kết hợp và chỉ cộng phần tiền mặt', async () => {
    const l = (uuid, payment_method, amount, meta_data) => ({ id: uuid, uuid, amount, payment_method, created_at: VN('2026-12-18T10:00:00'), meta_data });
    bang.photo_sessions = [
        l('a', 'cash', 60000, { cash_inserted: 60000 }),
        l('b', 'cash+qr', 100000, { cash_inserted: 40000, qr_paid: 60000 }),
        l('c', 'code+cash', 70000, { cash_inserted: 20000, payment_code: 'X', payment_code_value: 50000, payment_code_applied: 50000 }),
        l('d', 'qr', 60000, {}), l('e', 'code', 50000, { payment_code: 'Y', payment_code_applied: 50000 }),
    ];
    const cash = await ngay('2026-12-18', { paymentMethod: 'cash' });
    assert.equal(cash.body.totalRevenue, 120000);
    assert.deepEqual(cash.body.transactions.map((t) => t.id).sort(), ['a', 'b', 'c']);
    assert.equal((await ngay('2026-12-18', { paymentMethod: 'qr' })).body.totalRevenue, 120000);
    assert.equal((await ngay('2026-12-18')).body.totalRevenue, 340000);
});

// ---------------------------------------------------------------- lượt chụp, album
const luu = (body) => goi(sessions, { body: { session_id: 'L1', amount: 60000, payment_method: 'cash', ...body } });
test('gửi bù mang giờ khách chụp; bản thường không chỉnh được giờ', async () => {
    const homQua = Date.now() - 26 * 3600000;
    await luu({ chup_luc: homQua, meta_data: { gui_bu: true } });
    assert.equal(Date.parse(bang.photo_sessions[0].created_at), homQua);
    await luu({ session_id: 'L2', chup_luc: homQua, meta_data: {} });
    assert.ok(Date.now() - Date.parse(bang.photo_sessions[1].created_at) < 5000);
    await luu({ session_id: 'L3', chup_luc: Date.now() + 1e7, meta_data: { gui_bu: true } });
    assert.ok(Date.parse(bang.photo_sessions[2].created_at) <= Date.now());
});

test('trang tải lại giữa lượt: bản đầy đủ sau bản dự phòng vẫn có khung, tiền không đổi', async () => {
    await luu({ meta_data: { gui_bu: true, device_id: 'P1', cash_inserted: 60000 } });
    await luu({ amount: 1, composite_url: 'https://r2/c.jpg', meta_data: { device_id: 'P1', cash_inserted: 0, frame_url: 'https://r2/k.png', frame_config: { boxes: [1] } } });
    const d = bang.photo_sessions[0];
    assert.equal(d.amount, 60000);
    assert.equal(d.meta_data.cash_inserted, 60000);
    assert.equal(d.meta_data.frame_url, 'https://r2/k.png');
    assert.equal(d.meta_data.gui_bu, undefined);
    await luu({ meta_data: { frame_url: 'https://xau/x.png' } });
    assert.equal(bang.photo_sessions[0].meta_data.frame_url, 'https://r2/k.png');
});

test('ảnh tải hỏng: không lưu địa chỉ nội bộ của booth, giữ chỗ và điền bù được', async () => {
    await luu({ photos: [{ url: 'blob:http://localhost/1', video_url: null }, { url: 'https://r2/2.jpg' }] });
    assert.deepEqual(bang.photo_sessions[0].photos.map((p) => p.url), [null, 'https://r2/2.jpg']);
    await luu({ photos: [{ url: 'https://r2/1.jpg' }, { url: 'https://xau/2.jpg' }] });
    assert.deepEqual(bang.photo_sessions[0].photos.map((p) => p.url), ['https://r2/1.jpg', 'https://r2/2.jpg']);
    // Gửi sớm mới có ảnh, bản đủ tới sau có thêm video: điền video, không đụng ảnh đã có.
    await luu({ photos: [{ url: 'https://xau/1.jpg', video_url: 'https://r2/1.webm', video_public_id: 'v1' }, { url: 'https://r2/2.jpg' }] });
    assert.deepEqual(bang.photo_sessions[0].photos[0], { url: 'https://r2/1.jpg', video_url: 'https://r2/1.webm', video_public_id: 'v1' });
});

test('tải 30 khung cùng lúc: khung nào cũng lưu được, dấu đổi khung vẫn được ghi', async () => {
    datApp({ price: 70000 });
    tuyChinh.tre = 60;
    const kq = await Promise.all(Array.from({ length: 30 }, (_, i) => goi(frames, { body: { boxes: [{ x: 1 }] }, query: { layout: 'strip_4', name: `k${i}.png`, resource: 'config' }, headers: admin })));
    assert.deepEqual([...new Set(kq.map((k) => k.status))], [200]);
    assert.ok(app().frame_revision > 0);
    assert.equal(app().price, 70000);
});

test('mất kết nối DB (PGRST002) không bị coi là chưa có bảng', async () => {
    datApp({ price: 90000 });
    tuyChinh.loiBang = (t) => (t === 'app_configs' || t === 'photo_sessions' ? { message: 'Could not query the database for the schema cache. Retrying.', code: 'PGRST002' } : null);
    const cu = console.error; console.error = () => {};
    assert.equal((await goi(config, { method: 'GET' })).status, 500);
    assert.equal((await goi(config, { body: { price: 100000 }, headers: admin })).status, 500);
    assert.equal((await luu({})).status, 500);
    console.error = cu;
});

test('dọn ảnh bị cắt giữa chừng: phần đã xoá được đánh dấu, lần sau làm tiếp', async () => {
    bang.photo_sessions = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, uuid: `L${i}`, status: 'active', created_at: luc(-60 * 72 + i), expires_at: luc(-60), photos: [{ public_id: `r2:booth/${i}.jpg` }] }));
    Object.assign(process.env, { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_PHOTOS_BUCKET: 'd', R2_PHOTOS_PUBLIC_URL: 'https://r2' });
    const that = globalThis.fetch; const gioThat = Date.now; let troi = 0; let goiR2 = 0;
    globalThis.fetch = (u, o) => {
        if (!String(u).includes('r2.cloudflarestorage.com')) return that(u, o);
        if (o?.method === 'GET') return Promise.resolve(new Response('<ListBucketResult></ListBucketResult>')); // quét ảnh mồ côi
        goiR2 += 1; troi += 1000; // mỗi lần xoá "mất" 1 giây
        return Promise.resolve(new Response('', { status: 200 }));
    };
    Date.now = () => gioThat() + troi;
    const don = () => goi(sessions, { method: 'GET', query: { action: 'cleanup' }, headers: { authorization: 'Bearer cron-test' } });
    const xong = () => bang.photo_sessions.filter((s) => s.status === 'expired').length;
    try {
        const r1 = await don();
        assert.equal(xong(), 40); // hai nhóm 20 rồi hết giờ
        assert.equal(r1.body.moreLikely, true);
        troi = 0;
        await don();
        assert.deepEqual([xong(), goiR2], [50, 50]); // không xoá lại từ đầu
    } finally { globalThis.fetch = that; Date.now = gioThat; }
});

test('dọn mã thanh toán: phải có khoá, và giữ mã 1 năm vì trang Mã, trang Doanh thu, file Excel còn cần', async () => {
    const NGAY = 24 * 60;
    bang.payment_codes = [
        { id: 1, code: 'DUNG-30', is_used: true, used_at: luc(-30 * NGAY), claimed_by: 'nv' },
        { id: 2, code: 'DUNG-400', is_used: true, used_at: luc(-400 * NGAY), claimed_by: 'nv' },
        { id: 3, code: 'HET-30', is_used: false, expires_at: luc(-30 * NGAY) },
        { id: 4, code: 'HET-400', is_used: false, expires_at: luc(-400 * NGAY) },
        { id: 5, code: 'KHONG-HAN', is_used: false, expires_at: null },
    ];
    const don = (headers) => goi(codes, { method: 'GET', query: { action: 'cleanup' }, headers });
    for (const h of [{}, { authorization: 'Bearer sai' }]) assert.equal((await don(h)).status, 401);
    assert.equal(bang.payment_codes.length, 5);
    assert.equal((await don({ authorization: 'Bearer cron-test' })).status, 200);
    assert.deepEqual(bang.payment_codes.map((m) => m.code), ['DUNG-30', 'HET-30', 'KHONG-HAN']);
});

test('dọn ảnh R2: xoá hỏng thì lần sau xoá lại, xong mới đánh dấu hết hạn', async () => {
    const l = (i) => ({ id: i, uuid: `L${i}`, status: 'active', created_at: luc(-60 * 72), expires_at: luc(-60), photos: [{ public_id: `r2:booth/${i}.jpg` }] });
    bang.photo_sessions = [l(1), l(2)];
    Object.assign(process.env, { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_PHOTOS_BUCKET: 'd', R2_PHOTOS_PUBLIC_URL: 'https://r2' });
    const that = globalThis.fetch; const cu = console.error; console.error = () => {};
    let loi = true; const xoa = [];
    globalThis.fetch = (u, o) => {
        if (!String(u).includes('r2.cloudflarestorage.com')) return that(u, o);
        if (o?.method === 'GET') return Promise.resolve(new Response('<ListBucketResult></ListBucketResult>')); // quét ảnh mồ côi
        const ok = !(loi && String(u).endsWith('/1.jpg')); if (ok) xoa.push(String(u).split('/').pop());
        return Promise.resolve(new Response('', { status: ok ? 200 : 500 }));
    };
    const don = () => goi(sessions, { method: 'GET', query: { action: 'cleanup' }, headers: { authorization: 'Bearer cron-test' } });
    try {
        await don();
        assert.deepEqual(bang.photo_sessions.map((s) => s.status), ['active', 'expired']);
        loi = false;
        await don();
        assert.deepEqual(bang.photo_sessions.map((s) => s.status), ['expired', 'expired']);
        assert.deepEqual(xoa, ['2.jpg', '1.jpg']);
    } finally { globalThis.fetch = that; console.error = cu; }
});

// ---------------------------------------------------------------- 22/12: cài đặt máy và thứ tự khung nằm chung một dòng
const { default: devices } = await nap('api/devices.js');
const dong = (key) => bang.app_configs.find((r) => r.key === key)?.config;
const nhipTim = () => goi(devices, { body: { action: 'heartbeat', deviceId: 'may-1', name: 'Phòng 1' } });
const doiMay = (id, them) => goi(devices, { method: 'PUT', body: { id, ...them }, headers: admin });
const xepKhung = (layout, ten) => goi(frames, { query: { layout, resource: 'order' }, body: { names: [ten] }, headers: admin });

test('đọc cài đặt máy bị lỗi: nhịp tim không tắt Ảnh thẻ, lưu thì báo lỗi chứ không xoá máy khác', async () => {
    bang.devices = [{ id: 'd1', device_id: 'may-1', name: 'P1' }, { id: 'd2', device_id: 'may-2', name: 'P2' }];
    bang.app_configs = [{ key: 'device_features', config: { 'may-1': { id_photo: true } }, updated_at: luc(-5) }];
    assert.equal((await nhipTim()).body.id_photo, true);
    tuyChinh.loiBang = (t, m) => t === 'app_configs' && m === 'GET';
    const cu = [console.error, console.warn]; console.error = () => {}; console.warn = () => {};
    try {
        const nt = await nhipTim();
        assert.deepEqual([nt.status, nt.body.id_photo, nt.body.remote_dt], [200, undefined, undefined]);
        assert.equal((await doiMay('d2', { id_photo: true })).status, 500);
        assert.equal((await xepKhung('strip_4', 'a.png')).status, 500);
    } finally { [console.error, console.warn] = cu; }
    assert.deepEqual(dong('device_features'), { 'may-1': { id_photo: true } });
    assert.equal(dong('frame_order'), undefined);
});

test('sửa hai máy và hai bố cục cùng lúc: không mất của nhau', async () => {
    for (let i = 0; i < 6; i += 1) {
        lamMoi(); tuyChinh.tre = 12;
        bang.devices = ['1', '2'].map((so) => ({ id: `d${so}`, device_id: `may-${so}`, name: so }));
        const kq = await Promise.all([doiMay('d1', { id_photo: true }), doiMay('d2', { remote_dt: true }), xepKhung('strip_4', 'a.png'), xepKhung('grid_6', 'b.png')]);
        assert.deepEqual(kq.map((k) => k.status), [200, 200, 200, 200]);
        assert.deepEqual(dong('device_features'), { 'may-1': { id_photo: true }, 'may-2': { remote_dt: true } });
        assert.deepEqual(dong('frame_order'), { strip_4: ['a.png'], grid_6: ['b.png'] });
    }
});

// ---------------------------------------------------------------- 22/12 đợt 2
const { hashPassword: bam } = await nap('lib/auth.js');
const lang = async (viec) => { const cu = [console.error, console.warn]; console.error = () => {}; console.warn = () => {}; try { return await viec(); } finally { [console.error, console.warn] = cu; } };
const hongMotLan = (t, m, lan = 1) => (ten, method) => ten === t && method === m && lan-- > 0; // chỉ hỏng `lan` lần đầu
const codesGoi = (action, them, headers = admin) => goi(codes, { body: { action, ...them }, headers });
const nv = (u, role, mk, them = {}) => ({ id: u, username: u, role, active: true, password_hash: bam(mk), ...them });
const vao = async (username, password) => ({ authorization: `Bearer ${(await codesGoi('login', { username, password }, {})).body.token}` });

test('đọc tên máy bị lỗi: không đổi tên phòng thành tên mặc định của booth, không xoá danh sách máy khác', async () => {
    bang.devices = [{ id: 'd3', device_id: 'may-3', name: 'Phòng 3' }];
    bang.app_configs = [{ key: 'booth_machines', config: { 'may-1': { PC1: { version: '0.0.46', last_seen: luc(0) } } }, updated_at: luc(-5) }];
    const nhip = () => goi(devices, { body: { action: 'heartbeat', deviceId: 'may-3', name: 'Máy Chụp 1', machine: { hostname: 'PC3', version: '0.0.46' } } });
    tuyChinh.loiBang = (t, m) => m === 'GET' && (t === 'devices' || t === 'app_configs');
    await lang(nhip);
    assert.equal(bang.devices[0].name, 'Phòng 3');
    assert.deepEqual(Object.keys(bang.app_configs[0].config), ['may-1']);
    tuyChinh.loiBang = null;
    assert.equal((await nhip()).body.name, 'Phòng 3');
    assert.deepEqual(Object.keys(bang.app_configs[0].config).sort(), ['may-1', 'may-3']);
    const { updated_at } = bang.app_configs[0];
    await nhip();
    assert.equal(bang.app_configs[0].updated_at, updated_at); // không có gì mới: không ghi lại mỗi phút
});

test('cộng dấu: database lỗi một nhịp vẫn cộng đúng một dấu; lỗi hẳn thì khách bấm lại vẫn được cộng', async () => {
    const datThe = () => {
        bang.loyalty_cards = [{ phone: '0905123456', stamps: 4, pin_hash: 'x', updated_at: luc(-9), last_stamp_at: luc(-9) }];
        bang.loyalty_log = [];
        bang.photo_sessions = [{ id: 1, uuid: 'luot-0001', amount: 60000, payment_method: 'cash', meta_data: {}, created_at: luc(-1) }];
    };
    const cong = () => lang(() => goi(codes, { body: { action: 'td-cong', phone: '0905123456', session_id: 'luot-0001' } }).catch((e) => ({ loi: e.message })));
    for (const che of ['loiBang', 'matPhanHoi']) { // hỏng trước khi ghi / ghi rồi mà mất phản hồi
        datThe(); tuyChinh[che] = hongMotLan('loyalty_cards', 'PATCH');
        assert.equal((await cong()).status, 200, che);
        assert.deepEqual([bang.loyalty_cards[0].stamps, bang.loyalty_log.length], [5, 1], che);
        assert.equal((await cong()).body.da_cong_truoc, true);
        assert.equal(bang.loyalty_cards[0].stamps, 5, che);
        tuyChinh[che] = null;
    }
    datThe(); tuyChinh.loiBang = (t, m) => t === 'loyalty_cards' && m === 'PATCH';
    assert.notEqual((await cong()).status, 200);
    assert.deepEqual([bang.loyalty_cards[0].stamps, bang.loyalty_log.length], [4, 1]); // không rõ đã ghi chưa -> giữ nhật ký
    tuyChinh.loiBang = null;
    bang.loyalty_log[0].created_at = luc(-1);
    assert.equal((await cong()).status, 200);
    assert.equal(bang.loyalty_cards[0].stamps, 5);
});

test('dùng voucher tích điểm: database lỗi một nhịp thì thẻ vẫn về 0, không đổi được lần hai', async () => {
    for (const [che, m] of [['loiBang', 'PATCH'], ['matPhanHoi', 'PATCH'], ['loiBang', 'GET']]) {
        bang.loyalty_cards = [{ tenant_id: 'A', phone: '0905123456', stamps: 10, pin_hash: 'x', updated_at: luc(-9), last_stamp_at: luc(-9) }];
        bang.loyalty_log = [];
        bang.payment_codes = [{ id: 'c1', tenant_id: 'A', code: '111111', value: 100000, is_used: false, loyalty_phone: '0905123456', loyalty_stamps: 10, expires_at: luc(20) }];
        tuyChinh[che] = hongMotLan('loyalty_cards', m);
        const kq = await lang(() => goi(codes, { body: { action: 'use', id: 'c1', session_id: 'luot-1' } }));
        assert.equal(kq.status, 200, JSON.stringify(kq.body));
        assert.deepEqual([bang.loyalty_cards[0].stamps, bang.loyalty_log.map((d) => [d.kind, d.stamps_truoc])], [0, [['doi', 10]]], `${che} ${m}`);
        tuyChinh[che] = null;
    }
});

test('đổi mật khẩu nhân viên: máy đã đăng nhập từ trước phải đăng nhập lại; admin tự đổi thì máy đang dùng vẫn vào', async () => {
    bang.staff_accounts = [nv('chu', 'admin', 'matkhau1'), nv('nv1', 'staff', 'matkhau1')];
    const [chu, chuMayKhac, mayCu] = [await vao('chu', 'matkhau1'), await vao('chu', 'matkhau1'), await vao('nv1', 'matkhau1')];
    const xem = (h) => codesGoi('stock', {}, h).then((k) => k.status);
    assert.deepEqual([await xem(chu), await xem(mayCu)], [200, 200]);
    const doi = await codesGoi('staff-reset', { id: 'nv1', password: 'matkhau2' }, chu);
    assert.deepEqual([doi.status, doi.body.token], [200, undefined]);
    assert.deepEqual([await xem(mayCu), await xem(await vao('nv1', 'matkhau2')), await xem(chu)], [401, 200, 200]);
    const tuDoi = await codesGoi('staff-reset', { id: 'chu', password: 'matkhau3' }, chu);
    assert.deepEqual([await xem(chuMayKhac), await xem({ authorization: `Bearer ${tuDoi.body.token}` })], [401, 200]);
    assert.ok(!JSON.stringify([doi.body, tuDoi.body]).includes('pbkdf2'));
    // Token cấp trước bản này (không mang dấu mật khẩu) vẫn dùng được tới khi hết hạn: cập nhật web không đá nhân viên ra.
    assert.equal(await xem({ authorization: `Bearer ${signToken({ u: 'nv1', r: 'staff', t: 'A' })}` }), 200);
});

test('không khoá / xoá được admin cuối cùng, kể cả khi đọc danh sách bị lỗi; admin đã khoá thì xoá được', async () => {
    bang.staff_accounts = [nv('chu', 'admin', 'matkhau1'), nv('chu2', 'admin', 'matkhau1', { active: false })];
    const chu = await vao('chu', 'matkhau1');
    assert.equal((await codesGoi('staff-toggle', { id: 'chu', active: false }, chu)).status, 400);
    assert.equal((await codesGoi('staff-delete', { id: 'chu' }, chu)).status, 400);
    let lan = 0;
    tuyChinh.loiBang = (t, m) => t === 'staff_accounts' && m === 'GET' && ++lan > 1; // lần 1 = kiểm đăng nhập
    assert.equal((await lang(() => codesGoi('staff-delete', { id: 'chu' }, chu))).status, 500);
    tuyChinh.loiBang = null;
    assert.equal(bang.staff_accounts.length, 2);
    assert.equal((await codesGoi('staff-delete', { id: 'chu2' }, chu)).status, 200);
    assert.deepEqual(bang.staff_accounts.map((a) => a.id), ['chu']);
});

test('khách chuyển thiếu rồi bỏ đi: Doanh thu hiện khoản đã nhận; phần thiếu trả tiền mặt thì không tính hai lần', async () => {
    const don = (code, tu, them = {}) => ({ id: code, code, session_id: `don-${code}`, amount: 60000, status: 'pending', created_at: luc(-5), paid_at: null, raw_payload: { device_id: 'may-1', transfers: tu.map((so) => ({ transferAmount: so })) }, ...them });
    bang.payments = [don('TOMA11111111', [20000, 10000]), don('TOMA22222222', [30000]), don('TOMA33333333', [], { raw_payload: { device_id: 'may-1' } })];
    bang.photo_sessions = [{ id: 1, uuid: 'luot-2222', amount: 60000, payment_method: 'cash+qr', status: 'active', created_at: luc(-3), meta_data: { device_id: 'may-1', payment_method: 'cash+qr', cash_inserted: 30000, sepay_order_code: 'TOMA22222222' } }];
    const xem = (query = {}) => goi(revenue, { method: 'GET', query, headers: admin }).then((k) => k.body);
    const kq = await xem();
    assert.deepEqual(kq.transactions.map((t) => [t.value, !!t.chuyen_thieu, t.device_id, t.tien_thua || 0]).sort(), [[30000, true, 'may-1', 0], [60000, false, 'may-1', 0]]);
    assert.equal(kq.totalRevenue, 90000);
    assert.equal(kq.transactions.find((t) => !t.chuyen_thieu).status, 'active');
    assert.equal((await xem({ paymentMethod: 'qr' })).totalRevenue, 60000);
    assert.equal((await xem({ paymentMethod: 'cash' })).totalRevenue, 30000);
});

test('webhook: nội dung có tên quán hoặc số nối liền sau mã vẫn vào đúng đơn', async () => {
    for (const content of ['tomatophotobooth TOMA12345678', 'TOMATOMA12345678', 'TOMA123456782026 CK nhanh', 'CK toma12345678.']) {
        bang.payments = [{ id: 'p1', code: 'TOMA12345678', amount: 60000, status: 'pending', raw_payload: {} }];
        const kq = await goi(webhook, { body: { id: 9, transferAmount: 60000, transferType: 'in', content }, headers: { 'x-api-key': 'khoa-sepay-test' } });
        assert.deepEqual([kq.status, kq.body.code, bang.payments[0].status], [200, 'TOMA12345678', 'paid'], content);
    }
    const la = await goi(webhook, { body: { id: 10, transferAmount: 60000, transferType: 'in', content: 'tomatophotobooth TOMA99999999' }, headers: { 'x-api-key': 'khoa-sepay-test' } });
    assert.deepEqual([la.status, la.body.message], [200, 'Payment not found']);
});

test('khung: trang quản lý báo lỗi khi không đọc được thứ tự (booth vẫn nhận khung); xoá được khung tên gốc có ngoặc', async () => {
    const thuMuc = 'tomato/frames/strip_4';
    const dat = (...ten) => ten.forEach((t) => kho.set(`${thuMuc}/${t}`, { buf: Buffer.from('{}'), luc: luc(0) }));
    const con = () => [...kho.keys()].filter((k) => k.startsWith(thuMuc)).map((k) => k.slice(thuMuc.length + 1)).sort();
    dat('a.png', 'a.png.config.json');
    tuyChinh.loiBang = (t, m) => t === 'app_configs' && m === 'GET';
    const xem = (them) => lang(() => goi(frames, { method: 'GET', query: { layout: 'strip_4', ...them } })).then((k) => k.status);
    assert.deepEqual([await xem({}), await xem({ tat_ca: '1' })], [200, 500]);
    tuyChinh.loiBang = null;
    const xoa = (name) => goi(frames, { method: 'DELETE', query: { layout: 'strip_4', name }, headers: admin });
    dat('Khung (1).png', 'Khung _1_.png.config.json', 'Khung _1_.png.icon.png');
    assert.equal((await xoa('Khung (1).png')).status, 200);
    assert.deepEqual(con(), ['a.png', 'a.png.config.json']);
    dat('Khung (1).png', 'Khung _1_.png', 'Khung _1_.png.config.json'); // hai khung khác nhau: chỉ xoá đúng tấm được chọn
    await xoa('Khung (1).png');
    assert.deepEqual(con(), ['Khung _1_.png', 'Khung _1_.png.config.json', 'a.png', 'a.png.config.json']);
    await xoa('a.png');
    assert.deepEqual(con(), ['Khung _1_.png', 'Khung _1_.png.config.json']);
});

test('độ mượt 30 ngày đọc hết các lượt, không dừng ở 1000', async () => {
    bang.photo_sessions = Array.from({ length: 1700 }, (_, i) => ({ id: i, uuid: `u${i}`, created_at: luc(-i), meta_data: { device_id: 'may-1', do_muot: { buoc: {} } } }));
    const kq = await goi(devices, { method: 'GET', query: { resource: 'do-muot', ngay: '30' }, headers: admin });
    assert.equal(kq.status, 200, JSON.stringify(kq.body));
    assert.ok(JSON.stringify(kq.body).includes('1700'), JSON.stringify(kq.body).slice(0, 300));
});

// ---------------------------------------------------------------- 22/12 đợt 2, chỉ bản production
test('xoá doanh thu khi có hàng nghìn lượt: xoá hết, kể cả ảnh trên R2; ảnh xoá hỏng thì giữ nguyên dữ liệu', async () => {
    Object.assign(process.env, { R2_ACCOUNT_ID: 'tk', R2_ACCESS_KEY_ID: 'a', R2_SECRET_ACCESS_KEY: 'b', R2_PHOTOS_BUCKET: 'anh', R2_PHOTOS_PUBLIC_URL: 'https://r2.test', PHOTO_STORAGE: 'r2' });
    const goc = globalThis.fetch; const daXoa = []; let r2Hong = true;
    globalThis.fetch = (u, o) => {
        if (!String(u).includes('r2.cloudflarestorage.com')) return goc(u, o);
        if (r2Hong) return Promise.resolve(new Response('', { status: 500 }));
        daXoa.push(new URL(u).pathname); return Promise.resolve(new Response(null, { status: 204 }));
    };
    try {
        bang.staff_accounts = [nv('chu', 'admin', 'matkhau1')];
        const chu = await vao('chu', 'matkhau1');
        bang.payment_codes = Array.from({ length: 120 }, (_, i) => ({ id: `m${i}`, code: String(100000 + i), is_used: false }));
        bang.payments = [{ id: 'p1', code: 'TOMA12345678', amount: 1, status: 'paid', created_at: luc(-1) }];
        bang.photo_sessions = Array.from({ length: 1300 }, (_, i) => ({ id: crypto.randomUUID(), uuid: `u${i}`, status: i < 3 ? 'active' : 'expired', composite_public_id: `r2:booth/2026-12-22/${i}.jpg`, photos: [], meta_data: {}, created_at: luc(-9) }));
        const xoa = (password) => lang(() => goi(revenue, { body: { action: 'reset', password }, headers: chu }));
        const dem = () => [bang.photo_sessions.length, bang.payment_codes.length, bang.payments.length];
        assert.equal((await xoa('sai')).status, 403);
        assert.equal((await xoa('matkhau1')).status, 500);
        assert.deepEqual(dem(), [1300, 120, 1]);
        r2Hong = false;
        const kq = await xoa('matkhau1');
        assert.equal(kq.status, 200, JSON.stringify(kq.body));
        assert.deepEqual(dem(), [0, 0, 0]);
        assert.deepEqual([kq.body.deleted.deletedSessions, kq.body.deleted.deletedCodes], [1300, 120]);
        assert.deepEqual(daXoa.sort(), [0, 1, 2].map((i) => `/anh/booth/2026-12-22/${i}.jpg`));
    } finally { globalThis.fetch = goc; ['R2_ACCOUNT_ID', 'PHOTO_STORAGE'].forEach((k) => delete process.env[k]); }
});

test('xúc xắc: không đọc được cài đặt thì báo lỗi, không tự bật chương trình đang tắt', async () => {
    bang.staff_accounts = [nv('nv1', 'staff', 'matkhau1')];
    const h = await vao('nv1', 'matkhau1');
    bang.app_configs = [{ key: 'xuc_xac', config: { bat: false, uu_dai: { 1: 'Giảm 10K' } }, updated_at: luc(-5) }];
    assert.equal((await codesGoi('dice-roll', {}, h)).status, 403);
    tuyChinh.loiBang = (t) => t === 'app_configs';
    assert.equal((await lang(() => codesGoi('dice-roll', {}, h))).status, 500);
    assert.equal(bang.dice_rolls?.length || 0, 0);
});

test('bản sao cấu hình trong storage hỏng: giá đã lưu vào database thì không báo lưu lỗi', async () => {
    datApp({ price: 60000 });
    tuyChinh.loiKho = (viec) => viec === 'ghi';
    assert.equal((await lang(() => goi(config, { body: { price: 70000 }, headers: admin }))).status, 200);
    assert.equal(app().price, 70000);
});

// ---------------------------------------------------------------- rà soát đợt 3 (22/12)
test('tích điểm: ghi dấu mất phản hồi rồi mất luôn kết nối, bấm lại không đóng hai dấu; chưa đóng thì được đóng nốt', async () => {
    const cong = () => lang(() => goi(codes, { body: { action: 'td-cong', phone: '0905123456', session_id: 'luot-0001' } }).catch((e) => ({ status: 500, loi: e.message })));
    for (const daGhi of [true, false]) {
        bang.loyalty_cards = [{ phone: '0905123456', stamps: 4, pin_hash: 'x', updated_at: luc(-9), last_stamp_at: luc(-9) }];
        bang.loyalty_log = [];
        bang.photo_sessions = [{ id: 1, uuid: 'luot-0001', amount: 60000, payment_method: 'cash', meta_data: {}, created_at: luc(-1) }];
        let hong = false;
        tuyChinh.matPhanHoi = (t, m) => { if (daGhi && t === 'loyalty_cards' && m === 'PATCH') { hong = true; return true; } return false; };
        tuyChinh.loiBang = (t, m) => (t === 'loyalty_cards' && (hong || (!daGhi && m === 'PATCH')));
        assert.notEqual((await cong()).status, 200);
        tuyChinh.matPhanHoi = null; tuyChinh.loiBang = null;
        assert.deepEqual([bang.loyalty_cards[0].stamps, bang.loyalty_log.length], [daGhi ? 5 : 4, 1]);
        if (!daGhi) {
            assert.equal((await cong()).body.thu_lai, true); // vừa ghi xong: lần trước có thể còn đang chạy
            bang.loyalty_log[0].created_at = luc(-1);
        }
        assert.equal((await cong()).status, 200);
        assert.equal(bang.loyalty_cards[0].stamps, 5, String(daGhi));
        assert.equal((await cong()).body.da_cong_truoc, true);
        assert.equal(bang.loyalty_cards[0].stamps, 5, String(daGhi));
    }
});

test('PIN nhân viên: đổi trên trang quản lý, booth hỏi được đúng / sai, không ai đọc được PIN', async () => {
    datApp({ price: 70000, staff_pin: 'lo', mode_switch_password: 'lo' });
    const doi = (pin, h = admin) => goi(config, { body: { staff_pin_moi: pin }, headers: h });
    assert.equal((await doi('4821', {})).status, 401);
    for (const sai of ['12', 'abcd', '123456789', '']) assert.equal((await doi(sai)).status, 400, sai);
    assert.equal(app().pin_nv, undefined);
    assert.equal((await doi('4821')).status, 200);
    assert.match(app().pin_nv, /^[\w-]{24}:4$/);
    assert.ok(!JSON.stringify(app()).includes('4821'));
    const v = app().pin_nv;
    await goi(config, { body: { pin_nv: 'gia:4', countdown: 6 }, headers: admin });
    assert.equal(app().pin_nv, v);
    const cong = (await goi(config, { method: 'GET' })).body;
    assert.equal(cong.pin_nv, v);
    assert.equal(cong.staff_pin, undefined);
    assert.equal(cong.mode_switch_password, undefined);
    const hoi = (pin, may = 'P1') => goi(config, { body: { action: 'kiem_pin', pin, device_id: may } });
    assert.deepEqual((await hoi('4821')).body, { dung: true, v });
    for (let i = 0; i < 9; i += 1) assert.equal((await hoi(`${1000 + i}`)).body.dung, false);
    await hoi('0000');
    assert.equal((await hoi('4821')).status, 429);
    assert.deepEqual((await hoi('4821', 'P2')).body, { dung: true, v }); // máy khác cùng mạng không bị khoá lây
    for (let i = 0; i < 30; i += 1) await hoi('0000', `bia-${i}`);
    assert.equal((await hoi('4821', 'P3')).status, 429); // bịa mã máy để dò: chặn theo mạng
});

test('booth đã ẩn hiện lại được; danh sách đang ẩn trả về trang Doanh thu', async () => {
    datApp({ price: 70000 });
    const lam = (action) => goi(revenue, { body: { action, device_id: 'P9' }, headers: admin });
    await lam('hide_booth');
    assert.deepEqual((await goi(revenue, { method: 'GET', headers: admin })).body.hiddenBooths, ['P9']);
    await lam('unhide_booth');
    assert.deepEqual(app().hidden_booths, []);
});

test('đổi mật khẩu tài khoản chủ (ADMIN_PASSWORD): máy đang đăng nhập phải đăng nhập lại', async () => {
    datApp({ price: 70000 });
    const xem = (h) => goi(revenue, { method: 'GET', headers: h }).then((r) => r.status);
    assert.equal(await xem(admin), 200);
    assert.equal(await xem({ authorization: `Bearer ${signToken({ u: 'sep', r: 'admin', t: 'A', p: 1 })}` }), 401); // token cũ, không mang dấu
    process.env.ADMIN_PASSWORD = 'mat-khau-moi';
    try { assert.equal(await xem(admin), 401); } finally { process.env.ADMIN_PASSWORD = 'mk-sep'; }
});

test('thứ tự khung: tên có dấu / ngoặc vẫn đứng đúng chỗ đã xếp', async () => {
    const dat = (ten) => { kho.set(`tomato/frames/strip_4/${ten}`, { buf: Buffer.from('x'), luc: luc(-9) }); };
    ['a.png', 'Khung (1).png', 'z.png'].forEach(dat);
    const xem = async () => (await goi(frames, { method: 'GET', query: { layout: 'strip_4', tat_ca: '1' }, headers: admin })).body.map((f) => f.name);
    await goi(frames, { body: { names: ['z.png', 'Khung (1).png', 'a.png'] }, query: { layout: 'strip_4', resource: 'order' }, headers: admin });
    assert.deepEqual(await xem(), ['z.png', 'Khung (1).png', 'a.png']);
});

test('lệnh in thêm không được tính là tấm gốc đã in', async () => {
    const { coLenhGoc } = await nap('src/utils/printGuard.js');
    const j = (uuid, status) => ({ session_uuid: 'L', uuid, status });
    assert.equal(coLenhGoc([j('L', 'failed'), j('it-1', 'sent')], 'L'), false);
    assert.equal(coLenhGoc([j('it-1', 'sent'), j('L', 'pending')], 'L'), true);
});

test('xoá doanh thu quá nhiều ảnh cho một lần chạy: dừng đúng lúc, bấm lại thì làm tiếp', async () => {
    Object.assign(process.env, { R2_ACCOUNT_ID: 'tk', R2_ACCESS_KEY_ID: 'a', R2_SECRET_ACCESS_KEY: 'b', R2_PHOTOS_BUCKET: 'anh', R2_PHOTOS_PUBLIC_URL: 'https://r2.test', PHOTO_STORAGE: 'r2' });
    const goc = globalThis.fetch; const gio = Date.now; let daXoa = 0;
    globalThis.fetch = (u, o) => {
        if (!String(u).includes('r2.cloudflarestorage.com')) return goc(u, o);
        daXoa += 1;
        if (daXoa === 40) Date.now = () => gio() + 50000;
        return Promise.resolve(new Response(null, { status: 204 }));
    };
    try {
        bang.staff_accounts = [nv('chu', 'admin', 'matkhau1')];
        const chu = await vao('chu', 'matkhau1');
        bang.photo_sessions = Array.from({ length: 90 }, (_, i) => ({ id: crypto.randomUUID(), uuid: `u${i}`, status: 'active', composite_public_id: `r2:booth/2026-12-22/${i}.jpg`, photos: [], meta_data: {}, created_at: luc(-9) }));
        const xoa = () => lang(() => goi(revenue, { body: { action: 'reset', password: 'matkhau1' }, headers: chu }));
        const kq = await xoa();
        assert.equal(kq.status, 500);
        assert.match(kq.body.error, /40\/90/);
        assert.deepEqual([bang.photo_sessions.length, bang.photo_sessions.filter((s) => s.status === 'expired').length], [90, 40]);
        Date.now = gio;
        assert.equal((await xoa()).status, 200);
        assert.deepEqual([bang.photo_sessions.length, daXoa], [0, 90]);
    } finally { globalThis.fetch = goc; Date.now = gio; ['R2_ACCOUNT_ID', 'PHOTO_STORAGE'].forEach((k) => delete process.env[k]); }
});

test('ảnh mồ côi trên R2: chỉ xoá ảnh quá 3 ngày, đi hết các trang, dừng đúng lúc hết giờ', async () => {
    const { quetR2MoCoi } = await nap('api/sessions.js');
    const ngay = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    Object.assign(process.env, { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_PHOTOS_BUCKET: 'd', R2_PHOTOS_PUBLIC_URL: 'https://r2' });
    const dung = () => new Set([
        ...Array.from({ length: 1200 }, (_, i) => `booth/${ngay(20)}/${String(i).padStart(5, '0')}.jpg`),
        `booth/${ngay(4)}/a&b.jpg`, `booth/${ngay(3)}/giu.jpg`, `booth/${ngay(1)}/giu.jpg`, `booth/${ngay(0)}/giu.jpg`,
    ]);
    let r2 = dung(); const that = globalThis.fetch;
    globalThis.fetch = async (u, o) => {
        const url = new URL(u);
        if (!url.hostname.endsWith('r2.cloudflarestorage.com')) return that(u, o);
        if (o.method === 'DELETE') { r2.delete(decodeURIComponent(url.pathname).slice('/d/'.length)); return new Response(null, { status: 204 }); }
        const sau = url.searchParams.get('start-after') || '';
        const ds = [...r2].sort().filter((k) => k.startsWith(url.searchParams.get('prefix')) && k > sau).slice(0, 1000);
        return new Response(`<ListBucketResult>${ds.map((k) => `<Contents><Key>${k.replace('&', '&amp;')}</Key><Size>1</Size></Contents>`).join('')}</ListBucketResult>`);
    };
    try {
        assert.equal(await quetR2MoCoi(Date.now(), Date.now() + 30000), 1201);
        assert.deepEqual([...r2].map((k) => k.split('/')[1]), [ngay(3), ngay(1), ngay(0)]);
        r2 = dung();
        assert.equal(await quetR2MoCoi(Date.now(), Date.now() - 1), 0);
        assert.equal(r2.size, 1204);
    } finally { globalThis.fetch = that; }
});

test('bản sao cấu hình trên kho công khai không có dấu PIN', async () => {
    datApp({ price: 70000, pin_nv: 'dau', hidden_booths: ['P9'] });
    await goi(config, { body: { price: 80000 }, headers: admin });
    const sao = JSON.parse(kho.get('tomato/config/app.json').buf.toString());
    assert.deepEqual([sao.price, 'pin_nv' in sao, 'hidden_booths' in sao], [80000, false, false]);
    assert.equal(app().pin_nv, 'dau');
});
