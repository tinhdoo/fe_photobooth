// Mã PIN của thẻ tích điểm: đổi từ thẻ giấy sang số điện thoại, quên PIN, màn đổi voucher trên booth (lib/tichDiem.js) trên Supabase giả.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { bang, tuyChinh, lamMoi, goi } from './gia/supabase.mjs';

const { signToken, hashPassword } = await import('../lib/auth.js');
const codes = (await import('../api/codes.js')).default;
const nhanVien = { authorization: `Bearer ${signToken({ u: 'trinh', r: 'staff' })}` };
const SDT = '0905123456';
const truoc = (phut) => new Date(Date.now() - phut * 60000).toISOString();
const nv = (action, them = {}) => goi(codes, { body: { action, phone: SDT, ...them }, headers: nhanVien });
const booth = (them = {}) => goi(codes, { body: { action: 'td-doi', phone: SDT, ...them } });
const the = () => bang.loyalty_cards[0];
const cu = console.warn; console.warn = () => {}; test.after(() => { console.warn = cu; });
const dung = () => {
    lamMoi();
    Object.assign(bang, { loyalty_cards: [], loyalty_log: [], payment_codes: [], staff_accounts: [{ id: 1, username: 'trinh', role: 'staff', active: true }] });
};
beforeEach(dung);
const coThe = (them = {}) => { bang.loyalty_cards = [{ phone: SDT, stamps: 7, pin_hash: hashPassword('1234'), updated_at: truoc(9), last_stamp_at: truoc(9), ...them }]; };

test('thẻ giấy đổi sang số điện thoại: khách đặt PIN ngay tại quầy thì người khác biết số cũng không lấy được voucher', async () => {
    assert.equal((await nv('td-nv-sua', { dau: 7, ghi_chu: 'thẻ giấy' })).body.co_pin, false);
    const kq = await nv('td-nv-pin', { pin_moi: '2468' });
    assert.deepEqual([kq.status, kq.body.co_pin, kq.body.dau], [200, true, 7]);
    assert.equal((await booth({ pin_moi: '0000' })).status, 401);
    assert.deepEqual([(await booth({ pin: '2468' })).body.dau, (await booth({ pin: '2468', muc: 7 })).body.value], [7, 70000]);
    const nk = bang.loyalty_log.find((d) => d.kind === 'nv_dat_pin');
    assert.equal(nk.actor, 'trinh');
    assert.ok(!JSON.stringify(bang.loyalty_log).includes('2468')); // nhật ký không lộ PIN
});

test('PIN đặt tại quầy phải đủ 4 số; sai thì giữ PIN cũ', async () => {
    coThe();
    for (const pin_moi of ['12', '12345', 'abcd', '']) assert.equal((await nv('td-nv-pin', { pin_moi })).status, 400, pin_moi);
    assert.equal((await booth({ pin: '1234' })).status, 200);
});

test('trang quản lý mở từ trước khi cập nhật: bấm Xoá PIN vẫn xoá như cũ', async () => {
    coThe();
    assert.equal((await nv('td-nv-pin')).body.co_pin, false);
    assert.equal(the().pin_hash, null);
});

test('booth hỏi số điện thoại trước: có PIN thì xin PIN, chưa có thì mời đặt, số lạ báo ngay', async () => {
    coThe();
    const co = await booth();
    assert.deepEqual([co.status, co.body.can_nhap_pin, co.body.can_pin], [200, true, undefined]);
    assert.equal(co.body.dau, undefined); // chưa nhập PIN thì chưa cho biết số dấu
    coThe({ pin_hash: null });
    const chua = await booth();
    assert.deepEqual([chua.status, chua.body.can_pin, chua.body.can_nhap_pin], [200, true, undefined]);
    bang.loyalty_cards = [];
    assert.equal((await booth()).status, 404);
});

test('chỉ hỏi số điện thoại thì không tính là nhập sai PIN; đổi voucher mà thiếu PIN thì vẫn là sai', async () => {
    coThe();
    for (let i = 0; i < 12; i += 1) assert.equal((await booth()).status, 200);
    assert.equal((await booth({ pin: '1234' })).status, 200);
    assert.equal((await booth({ muc: 7 })).status, 401);
    assert.equal((await booth({ pin: '' })).status, 401);
    assert.equal(bang.payment_codes.length, 0);
});

test('đang bị khoá vì sai PIN thì hỏi số điện thoại cũng báo khoá', async () => {
    coThe();
    for (let i = 0; i < 5; i += 1) await booth({ pin: '9999' });
    assert.equal((await booth()).status, 429);
});

// Booth báo "nhờ nhân viên", nhân viên làm xong mà khách vẫn phải chờ 15 phút thì vô ích.
test('quên PIN bị khoá: nhân viên đặt lại hoặc xoá PIN xong là dùng được ngay, kể cả khi chưa có bảng đếm', async () => {
    for (const thieuBang of [false, true]) {
        for (const cach of ['dat', 'xoa']) {
            dung(); coThe();
            if (thieuBang) tuyChinh.loiBang = (t) => (t === 'rate_limits' ? { code: '42P01', message: 'relation "rate_limits" does not exist' } : false);
            for (let i = 0; i < 5; i += 1) await booth({ pin: '9999' });
            assert.equal((await booth({ pin: '1234' })).status, 429, `${cach} ${thieuBang}`);
            await nv('td-nv-pin', cach === 'dat' ? { pin_moi: '2468' } : {});
            const kq = await booth(cach === 'dat' ? { pin: '2468' } : { pin_moi: '2468' });
            assert.deepEqual([kq.status, kq.body.dau], [200, 7], `${cach} ${thieuBang}`);
        }
    }
});
