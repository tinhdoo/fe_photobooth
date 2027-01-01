// Tình trạng máy in / máy ảnh kiosk gửi kèm nhịp tim, và cách trang Thiết bị đọc nó.
import test from 'node:test';
import assert from 'node:assert/strict';
import { docSuCo } from '../src/utils/suCoBooth.js';
import { tinhTrangBooth } from '../src/utils/tinhTrangBooth.js';

const gia = (mayIn, mayAnh) => async (url) => {
    const b = url.includes('5001') ? mayAnh : mayIn;
    if (b === 'chet') throw new TypeError('Failed to fetch');
    return { ok: true, json: async () => b };
};
const doc = (mayIn, mayAnh, canon = true) => docSuCo({ diaChiMayIn: 'http://localhost:5000/api/hardware/status?chi=may_in', canon, lay: gia(mayIn, mayAnh) });
const TOT = { printer: { name: 'RX1', online: true, message: 'Đã kết nối' } };

test('mọi thứ tốt: chuỗi rỗng', async () => {
    assert.deepEqual(await doc(TOT, { ok: true, connected: true, mat: false, frame_fresh: true }), { may_in: '', may_anh: '' });
});

// Ở màn Chào live view tắt nên frame_fresh luôn false. Lấy nó làm "mất máy ảnh" là báo nhầm cả ngày.
test('màn Chào không có hình (live view tắt) KHÔNG phải mất máy ảnh', async () => {
    assert.equal((await doc(TOT, { ok: true, connected: true, mat: false, frame_fresh: false })).may_anh, '');
});

test('máy in lỗi, mất máy ảnh, phần mềm máy ảnh không chạy', async () => {
    assert.deepEqual(await doc({ printer: { name: 'RX1', online: false, message: 'Hết giấy', status: 'Offline' } }, { ok: true, connected: false, mat: true, mat_giay: 300 }), { may_in: 'Hết giấy', may_anh: 'Mất kết nối' });
    assert.equal((await doc(TOT, 'chet')).may_anh, 'Phần mềm máy ảnh không trả lời');
});

test('không biết thì không đoán: bỏ khoá đó', async () => {
    assert.deepEqual(await doc({ printer: { online: false, error: 'hỏi máy in quá lâu' } }, { ok: true }), {});
    assert.deepEqual(await doc({ printer: { online: false, status: 'Unknown', message: 'Không đọc được trạng thái Windows' } }, 'Canon Middleware OK'), {});
    assert.deepEqual(await doc('chet', { mat: false }), { may_anh: '' });
});

test('booth không dùng Canon: không hỏi máy ảnh', async () => {
    assert.deepEqual(await doc(TOT, 'chet', false), { may_in: '' });
});

const P = 60000;
const BG = Date.parse('2027-01-05T14:30:00+07:00');
const iso = (ms) => new Date(ms).toISOString();
const may = (phut, booth) => ({ last_active: iso(BG - phut * P), booth: booth && { ...booth, luc: iso(BG - phut * P) } });
test('trang Thiết bị: đang chạy, đang nghỉ, lỗi, lần cuối', () => {
    assert.deepEqual(tinhTrangBooth(may(1), BG), { mau: 'xanh', chu: 'Đang chạy' });
    assert.deepEqual(tinhTrangBooth(may(1, { nghi: true }), BG), { mau: 'xanh', chu: 'Đang chạy, màn hình nghỉ' });
    assert.deepEqual(tinhTrangBooth(may(1, { nghi: false, may_in: 'Hết giấy', may_anh: 'Mất kết nối' }), BG), { mau: 'do', chu: 'Máy in: Hết giấy · Máy ảnh: Mất kết nối' });
    assert.deepEqual(tinhTrangBooth(may(25), BG), { mau: 'xam', chu: 'Lần cuối 14:05' });
    assert.deepEqual(tinhTrangBooth(may(25 + 1440), BG), { mau: 'xam', chu: 'Lần cuối 14:05 04/01' });
    assert.deepEqual(tinhTrangBooth({ last_active: null }, BG), { mau: 'xam', chu: 'Chưa hoạt động' });
});
test('tình trạng cũ hơn nhịp tim mới nhất thì bỏ', () => {
    assert.equal(tinhTrangBooth({ last_active: iso(BG - P), booth: { nghi: false, may_in: 'Hết giấy', luc: iso(BG - 30 * P) } }, BG).chu, 'Đang chạy');
});
