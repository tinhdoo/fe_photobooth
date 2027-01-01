// Cảnh báo sự cố booth: API, gửi Telegram, nhịp tim. Chạy trên Supabase giả; Telegram giả ngay trong tiến trình (không ra mạng).
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { bang, tuyChinh, lamMoi, goi } from './gia/supabase.mjs';

const { signToken } = await import('../lib/auth.js');
const devices = (await import('../api/devices.js')).default;
const { kiemCanhBao } = await import('../lib/canhBaoCloud.js');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const admin = { authorization: `Bearer ${signToken({ u: 'sep', r: 'admin', mk: 'mk-sep' })}` };
const nhanVien = { authorization: `Bearer ${signToken({ u: 'nv', r: 'staff' })}` };

const tele = { gui: [], hong: null, capNhat: [] };
const fetchThat = globalThis.fetch;
globalThis.fetch = async (url, o) => {
    const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)/.exec(String(url));
    if (!m) return fetchThat(url, o);
    assert.equal(m[1], 'TOKEN-BI-MAT');
    const than = JSON.parse(o.body || '{}');
    const loi = tele.hong?.(m[2], than);
    const tra = (s, b) => new Response(JSON.stringify(b), { status: s });
    if (loi) return tra(loi, { ok: false, description: 'Forbidden: bot was blocked by the user' });
    if (m[2] === 'sendMessage' && than.text.length > 4096) return tra(400, { ok: false, description: 'Bad Request: message is too long' }); // giới hạn thật của Telegram
    if (m[2] === 'sendMessage') tele.gui.push(than);
    if (m[2] === 'getMe') return tra(200, { ok: true, result: { username: 'TomatoBoothBot' } });
    if (m[2] === 'getUpdates') return tra(200, { ok: true, result: tele.capNhat });
    return tra(200, { ok: true, result: {} });
};
test.after(() => { globalThis.fetch = fetchThat; });
const im = [console.log, console.warn, console.error]; console.log = () => {}; console.warn = () => {}; console.error = () => {};
test.after(() => { [console.log, console.warn, console.error] = im; });
beforeEach(() => { lamMoi(); Object.assign(tele, { gui: [], hong: null, capNhat: [] }); process.env.TELEGRAM_BOT_TOKEN = 'TOKEN-BI-MAT'; });

const truoc = (phut) => new Date(Date.now() - phut * 60000).toISOString();
const dong = (k) => (bang.app_configs || []).find((r) => r.key === k)?.config;
const caiDat = (them = {}) => ({ key: 'canh_bao', config: { gio_mo: '00:00', gio_dong: '00:00', giay: 50, chats: [{ id: 11, ten: 'Sếp' }], ...them }, updated_at: truoc(99) });
// P1 chết 12 phút trước (lượt cuối 20 phút trước), P2 P3 đang sống; việc kiểm vẫn chạy đều tới 2 phút trước.
function dung(them = {}) {
    bang.devices = [['P1', 12], ['P2', 1], ['P3', 1]].map(([id, p], i) => ({ id: i + 1, device_id: id, name: `Phòng ${id[1]}`, last_active: truoc(p), mode: 'payment' }));
    bang.photo_sessions = [{ id: 1, uuid: 'L1', created_at: truoc(20), meta_data: { device_id: 'P1' } }];
    bang.app_configs = [caiDat(them),
        { key: 'canh_bao_tt', config: { kiem_luc: Date.now() - 120000, moc_song: Date.now() - 9e6, may: {} }, updated_at: truoc(2) },
        ...['P1', 'P2', 'P3'].map((id) => ({ key: `paper:${id}`, config: { con_lai: 300 }, updated_at: truoc(2) }))];
}
const tim = (id, them = {}) => goi(devices, { body: { action: 'heartbeat', deviceId: id, ...them } });

test('chưa nối Telegram: nhịp tim chạy như cũ, không ghi thêm gì', async () => {
    dung({ chats: [] });
    assert.equal((await tim('P2')).status, 200);
    assert.equal(tele.gui.length, 0);
    assert.ok(dong('canh_bao_tt').kiem_luc < Date.now() - 100000);
});

test('booth khác mất kết nối: nhịp tim của booth đang sống gửi đúng một tin', async () => {
    dung();
    assert.equal((await tim('P2')).status, 200);
    assert.equal(tele.gui.length, 1);
    assert.equal(tele.gui[0].chat_id, 11);
    assert.match(tele.gui[0].text, /^🔴 Phòng 1 mất kết nối từ \d\d:\d\d$/);
    assert.match(dong('canh_bao_tt').gan_day[0].chu, /Phòng 1/);
    await tim('P3');
    assert.equal(tele.gui.length, 1);
});

test('nhiều nhịp tim cùng lúc vẫn chỉ một tin', async () => {
    for (let i = 0; i < 6; i += 1) {
        lamMoi(); tele.gui = []; dung(); tuyChinh.tre = 20;
        await Promise.all(['P2', 'P3', 'P2', 'P3'].map((id) => tim(id)));
        assert.equal(tele.gui.length, 1, `lần ${i}`);
    }
});

test('Telegram lỗi: nhịp tim vẫn chạy, lần kiểm sau gửi bù đúng một lần', async () => {
    dung(); tele.hong = () => 502;
    assert.equal((await tim('P2')).status, 200);
    assert.equal(tele.gui.length, 0);
    assert.ok(dong('canh_bao_tt').loi_gui);
    tele.hong = null;
    await kiemCanhBao(db, { bayGio: Date.now() + 70000 });
    assert.equal(tele.gui.length, 1);
    await kiemCanhBao(db, { bayGio: Date.now() + 140000 });
    assert.equal(tele.gui.length, 1);
    assert.equal(dong('canh_bao_tt').loi_gui, null);
});

test('một người chặn bot: người khác vẫn nhận, không gửi lặp', async () => {
    dung({ chats: [{ id: 11, ten: 'Sếp' }, { id: 22, ten: 'NV' }] });
    tele.hong = (lenh, t) => (t.chat_id === 11 ? 403 : 0);
    await tim('P2');
    assert.deepEqual(tele.gui.map((g) => g.chat_id), [22]);
    await kiemCanhBao(db, { bayGio: Date.now() + 70000 });
    assert.equal(tele.gui.length, 1);
});

test('phần cảnh báo hỏng không làm hỏng nhịp tim', async () => {
    dung(); tuyChinh.loiBang = (t) => t === 'app_configs' || t === 'photo_sessions';
    const kq = await tim('P2');
    assert.equal(kq.status, 200);
    assert.equal(kq.body.mode, 'payment');
    assert.equal(tele.gui.length, 0);
});

test('máy không theo dõi, máy đã lâu không chạy: không báo', async () => {
    dung({ theo_doi: { P1: false } });
    await tim('P2');
    assert.equal(tele.gui.length, 0);
    dung(); bang.devices[0].last_active = truoc(20 * 1440);
    await tim('P2');
    assert.equal(tele.gui.length, 0);
});

test('booth gửi tình trạng máy in, máy ảnh kèm nhịp tim: cất lại, lỗi lâu thì báo', async () => {
    dung({ theo_doi: { P1: false } });
    await tim('P2', { nghi: false, may_in: 'Hết giấy', may_anh: '' });
    assert.deepEqual({ ...dong('booth:P2'), luc: 0 }, { nghi: false, may_in: 'Hết giấy', may_anh: '', luc: 0 });
    bang.app_configs.find((r) => r.key === 'canh_bao_tt').config.may.P2.may_in.tu -= 4 * 60000;
    bang.app_configs.find((r) => r.key === 'canh_bao_tt').config.kiem_luc -= 70000;
    await tim('P2', { nghi: false, may_in: 'Hết giấy', may_anh: '' });
    assert.deepEqual(tele.gui.map((g) => g.text), ['🔴 Phòng 2: máy in lỗi (Hết giấy)']);
    await tim('P3', { nghi: 'lạ', may_in: { a: 1 }, may_anh: 'x'.repeat(500) });
    assert.equal(dong('booth:P3'), undefined);
    const ds = await goi(devices, { method: 'GET', headers: admin });
    assert.equal(ds.body.find((d) => d.device_id === 'P2').booth.may_in, 'Hết giấy');
});

// Nhịp tim không đăng nhập: ai biết địa chỉ cũng gửi được tên máy / lý do lỗi tuỳ ý -> không để lọt đường link vào tin báo.
test('chữ từ booth vào tin báo đã bỏ đường link', async () => {
    dung({ theo_doi: { P1: false } });
    bang.devices[1].name = 'Nhận quà tại https://xau.vn/a?b=1 ngay';
    bang.app_configs.find((r) => r.key === 'paper:P2').config.con_lai = 5;
    await tim('P3');
    assert.equal(tele.gui.length, 1);
    assert.equal(/[:/.?=]\S|https/.test(tele.gui[0].text.replace(/: còn.*/, '')), false, tele.gui[0].text);
    assert.match(tele.gui[0].text, /gần hết giấy: còn 5 tấm/);
});

test('đường kiểm theo lịch: chỉ bộ hẹn giờ của Vercel gọi được; cả quán mất mạng thì báo đủ', async () => {
    const goiLich = (headers = {}) => goi(devices, { method: 'GET', query: { resource: 'kiem-canh-bao' }, headers });
    dung();
    for (const h of [{}, admin, { authorization: 'Bearer sai' }]) assert.equal((await goiLich(h)).status, 401);
    assert.equal(tele.gui.length, 0);
    bang.devices.forEach((m) => { m.last_active = truoc(18); });
    bang.photo_sessions = ['P1', 'P2', 'P3'].map((id, i) => ({ id: i, uuid: id, created_at: truoc(25), meta_data: { device_id: id } }));
    bang.app_configs.find((r) => r.key === 'canh_bao_tt').config.kiem_luc = Date.now() - 19 * 60000;
    for (let i = 0; i < 3; i += 1) assert.deepEqual((await goiLich({ authorization: 'Bearer cron-test' })).body, { ok: true });
    assert.equal(tele.gui.length, 1);
    assert.deepEqual(tele.gui[0].text.split('\n').map((x) => x.slice(3, 23)), ['Phòng 1 mất kết nối ', 'Phòng 2 mất kết nối ', 'Phòng 3 mất kết nối ']);
});

test('chưa đặt CRON_SECRET trên Vercel: lịch vẫn canh được lúc cả quán mất mạng, không trả dữ liệu gì', async () => {
    // Đặt CRON_SECRET thì lịch dọn mã thanh toán cũng bật theo -> không bắt chủ quán phải đặt chỉ để nhận cảnh báo.
    const khoa = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    try {
        dung();
        bang.devices.forEach((m) => { m.last_active = truoc(18); });
        bang.photo_sessions = ['P1', 'P2', 'P3'].map((id, i) => ({ id: i, uuid: id, created_at: truoc(25), meta_data: { device_id: id } }));
        bang.app_configs.find((r) => r.key === 'canh_bao_tt').config.kiem_luc = Date.now() - 19 * 60000;
        for (let i = 0; i < 3; i += 1) assert.deepEqual((await goi(devices, { method: 'GET', query: { resource: 'kiem-canh-bao' } })).body, { ok: true });
        assert.equal(tele.gui.length, 1);
        assert.match(tele.gui[0].text, /Phòng 1[^]*Phòng 2[^]*Phòng 3/);
    } finally { process.env.CRON_SECRET = khoa; }
});

test('xem và sửa cảnh báo chỉ cho admin; không bao giờ trả token', async () => {
    dung();
    for (const h of [{}, nhanVien]) {
        assert.ok([401, 403].includes((await goi(devices, { method: 'GET', query: { resource: 'canh-bao' }, headers: h })).status));
        assert.ok([401, 403].includes((await goi(devices, { body: { action: 'canh-bao', viec: 'luu', giay: 1 }, headers: h })).status));
    }
    const kq = await goi(devices, { method: 'GET', query: { resource: 'canh-bao' }, headers: admin });
    assert.equal(kq.status, 200);
    assert.equal(JSON.stringify(kq.body).includes('TOKEN-BI-MAT'), false);
    assert.deepEqual([kq.body.co_bot, kq.body.cai_dat.giay, kq.body.chats], [true, 50, [{ id: 11, ten: 'Sếp' }]]);
    assert.deepEqual(kq.body.may.map((m) => [m.id, m.ten, m.theo_doi]), [['P1', 'Phòng 1', true], ['P2', 'Phòng 2', true], ['P3', 'Phòng 3', true]]);
});

test('lưu cài đặt: giữ người nhận và máy khác, giá trị sai thì từ chối', async () => {
    dung({ theo_doi: { P3: false } });
    const luu = (b) => goi(devices, { body: { action: 'canh-bao', viec: 'luu', ...b }, headers: admin });
    assert.equal((await luu({ gio_mo: '10:00', gio_dong: '21:30', giay: 80, theo_doi: { P1: false } })).status, 200);
    const c = dong('canh_bao');
    assert.deepEqual([c.gio_mo, c.gio_dong, c.giay, c.theo_doi, c.chats.length], ['10:00', '21:30', 80, { P3: false, P1: false }, 1]);
    for (const sai of [{ gio_mo: '9h' }, { giay: -1 }, { giay: '50' }, { theo_doi: { P1: 'co' } }]) assert.equal((await luu(sai)).status, 400, JSON.stringify(sai));
    assert.equal(dong('canh_bao').giay, 80);
});

test('nối Telegram bằng mã một lần', async () => {
    dung({ chats: [] });
    const lam = (viec, b = {}) => goi(devices, { body: { action: 'canh-bao', viec, ...b }, headers: admin });
    const noi = await lam('noi');
    assert.match(noi.body.ma, /^\d{6}$/);
    assert.equal(noi.body.link, `https://t.me/TomatoBoothBot?start=${noi.body.ma}`);
    tele.capNhat = [{ update_id: 1, message: { text: '/start 000', chat: { id: 5, first_name: 'Lạ' } } }];
    assert.equal((await lam('nhan')).body.cho, true);
    assert.equal(dong('canh_bao').chats.length, 0);
    tele.capNhat.push({ update_id: 2, message: { text: `/start ${noi.body.ma}`, chat: { id: 77, first_name: 'Trinh', last_name: 'N' } } });
    const nhan = await lam('nhan');
    assert.deepEqual(nhan.body.chats, [{ id: 77, ten: 'Trinh N' }]);
    assert.equal(dong('canh_bao').noi, null);
    assert.equal(tele.gui.at(-1).chat_id, 77);
    assert.equal((await lam('nhan')).status, 400); // mã đã dùng
    // nhóm chat, và bỏ người nhận
    const ma2 = (await lam('noi')).body.ma;
    tele.capNhat = [{ update_id: 3, message: { text: `/start@TomatoBoothBot ${ma2}`, chat: { id: -100, title: 'Nhóm booth' } } }];
    assert.equal((await lam('nhan')).body.chats.length, 2);
    assert.deepEqual((await lam('bo', { id: 77 })).body.chats, [{ id: -100, ten: 'Nhóm booth' }]);
});

test('mã nối hết hạn thì không nhận', async () => {
    dung({ chats: [], noi: { ma: '123456', han: Date.now() - 1000 } });
    tele.capNhat = [{ update_id: 1, message: { text: '/start 123456', chat: { id: 5, first_name: 'Lạ' } } }];
    assert.equal((await goi(devices, { body: { action: 'canh-bao', viec: 'nhan' }, headers: admin })).status, 400);
    assert.equal(dong('canh_bao').chats.length, 0);
});

test('gửi thử; chưa cài token thì nói rõ', async () => {
    dung();
    const thu = () => goi(devices, { body: { action: 'canh-bao', viec: 'thu' }, headers: admin });
    assert.equal((await thu()).status, 200);
    assert.equal(tele.gui.length, 1);
    tele.hong = () => 403;
    assert.equal((await thu()).status, 502);
    delete process.env.TELEGRAM_BOT_TOKEN;
    const kq = await thu();
    assert.equal(kq.status, 400);
    assert.match(kq.body.error, /TELEGRAM_BOT_TOKEN/);
    assert.equal((await goi(devices, { method: 'GET', query: { resource: 'canh-bao' }, headers: admin })).body.co_bot, false);
});

test('quá nhiều sự cố một lúc: tin dài quá 4096 ký tự thì chia ra, không mất tin nào', async () => {
    dung();
    const ma = Array.from({ length: 30 }, (_, i) => `M${i}`);
    bang.devices = ma.map((id, i) => ({ id: i + 1, device_id: id, name: `${id} ${'x'.repeat(40)}`, last_active: truoc(0.2), mode: 'payment' }));
    bang.app_configs = [caiDat(),
        { key: 'canh_bao_tt', config: { kiem_luc: Date.now() - 120000, moc_song: Date.now() - 9e6, may: Object.fromEntries(ma.map((id) => [id, { luc: Date.now() - 60000, giay: 0, may_in: { tu: Date.now() - 9e5 } }])) }, updated_at: truoc(2) },
        ...ma.flatMap((id) => [{ key: `paper:${id}`, config: { con_lai: 300 }, updated_at: truoc(1) },
            { key: `booth:${id}`, config: { nghi: false, may_in: 'y'.repeat(80), may_anh: '', luc: truoc(0.2) }, updated_at: truoc(1) }])];
    const luc = Date.now();
    await kiemCanhBao(db, { bayGio: luc });
    await kiemCanhBao(db, { bayGio: luc + 61000 });
    await kiemCanhBao(db, { bayGio: luc + 122000 });
    const het = tele.gui.map((g) => g.text).join('\n').split('\n').filter((d) => d.includes('máy in lỗi'));
    assert.equal(het.length, 30);
    assert.equal(new Set(het).size, 30);
    assert.ok(tele.gui.length >= 2);
    assert.deepEqual(dong('canh_bao_tt').cho_gui, []);
});
