// Cảnh báo sự cố booth: phần quyết định có báo hay không (lib/canhBao.js), chạy theo từng phút như ngoài đời.
import test from 'node:test';
import assert from 'node:assert/strict';
import { docCaiDat, tinhCanhBao, duocTheoDoi } from '../lib/canhBao.js';

const P = 60000;
const vn = (s) => Date.parse(`${s}:00+07:00`);
const CD = docCaiDat({ gio_mo: '09:00', gio_dong: '22:00', giay: 50 });
const may = (id, them = {}) => ({ id, ten: `Phòng ${id.slice(1)}`, luc: 0, giay: null, booth: null, luotCuoi: 0, ...them });
// Máy gửi nhịp tim mỗi phút trong các khoảng [từ, đến] -> lần gửi gần nhất tính tới lúc t.
const nhip = (t, ...khoang) => Math.max(0, ...khoang.map(([a, b]) => (t < a ? 0 : Math.min(t, b))));
function chay(tu, den, ds, { cai = CD, tt = {} } = {}) {
    const tin = [];
    for (let t = tu; t <= den; t += P) {
        const kq = tinhCanhBao({ bayGio: t, caiDat: cai, tt, may: ds(t) });
        tt = kq.tt;
        kq.tin.forEach((chu) => tin.push({ luc: new Date(t + 7 * 3600e3).toISOString().slice(11, 16), chu }));
    }
    return { tin, tt };
}

test('booth im 10 phút trong giờ mở cửa: báo một lần, sống lại báo một lần', () => {
    const d = '2027-01-05T';
    const { tin } = chay(vn(`${d}13:30`), vn(`${d}15:00`), (t) => [
        may('P1', { luc: nhip(t, [vn(`${d}09:00`), vn(`${d}14:05`)], [vn(`${d}14:40`), vn(`${d}23:00`)]), luotCuoi: vn(`${d}13:50`) }),
        may('P2', { luc: t, luotCuoi: vn(`${d}13:00`) }),
    ]);
    assert.equal(tin.length, 2, JSON.stringify(tin));
    assert.match(tin[0].chu, /Phòng 1 mất kết nối từ 14:05/);
    assert.ok(tin[0].luc >= '14:15' && tin[0].luc <= '14:16', tin[0].luc);
    assert.match(tin[1].chu, /Phòng 1 đã kết nối lại.*35 phút/);
});

test('mất mạng vài phút, hoặc máy khởi động lại: không báo', () => {
    const d = '2027-01-05T';
    const { tin } = chay(vn(`${d}13:30`), vn(`${d}15:00`), (t) => [
        may('P1', { luc: nhip(t, [vn(`${d}09:00`), vn(`${d}14:05`)], [vn(`${d}14:13`), vn(`${d}23:00`)]), luotCuoi: vn(`${d}14:00`) }),
    ]);
    assert.deepEqual(tin, []);
});

test('tắt máy lúc đóng cửa, sáng mở lại đúng giờ: cả đêm không báo gì', () => {
    const { tin } = chay(vn('2027-01-05T21:00'), vn('2027-01-06T10:30'), (t) => {
        const luc = nhip(t, [vn('2027-01-05T09:00'), vn('2027-01-05T21:48')], [vn('2027-01-06T09:10'), vn('2027-01-06T22:00')]);
        return [may('P1', { luc, luotCuoi: vn('2027-01-05T21:30'), booth: { nghi: false, luc } })];
    });
    assert.deepEqual(tin, []);
});

test('tới giờ mở cửa mà booth chưa bật: báo một lần', () => {
    const tat = vn('2027-01-05T22:05');
    const { tin } = chay(vn('2027-01-05T21:00'), vn('2027-01-06T11:00'), (t) => [
        may('P1', { luc: Math.min(t, tat), luotCuoi: vn('2027-01-05T21:40'), booth: { nghi: false, luc: Math.min(t, tat) } }),
    ]);
    assert.equal(tin.length, 1, JSON.stringify(tin));
    assert.match(tin[0].chu, /Phòng 1 chưa mở máy/);
    assert.ok(tin[0].luc >= '09:15' && tin[0].luc <= '09:20', tin[0].luc);
});

// Kiosk tới 0.0.47 tự ngừng nhịp tim khi 1 giờ không ai chạm: web không phân biệt được với mất kết nối.
test('booth cũ im sau 1 giờ vắng khách là đang nghỉ: không báo; booth mới báo được', () => {
    const d = '2027-01-05T';
    const ds = (moi) => (t) => {
        const luc = nhip(t, [vn(`${d}09:00`), vn(`${d}13:02`)]);
        return [may('P1', { luc, luotCuoi: vn(`${d}12:00`), booth: moi ? { nghi: false, luc } : null }), may('P2', { luc: t })];
    };
    const cu = chay(vn(`${d}12:30`), vn(`${d}15:00`), ds(false));
    assert.deepEqual(cu.tin, []);
    assert.equal(cu.tt.may.P1.nghi, true);
    assert.equal(chay(vn(`${d}12:30`), vn(`${d}15:00`), ds(true)).tin.length, 1);
});

test('booth mới báo đang nghỉ vẫn gửi nhịp tim: không báo', () => {
    const d = '2027-01-05T';
    assert.deepEqual(chay(vn(`${d}12:30`), vn(`${d}15:00`), (t) => [may('P1', { luc: t, booth: { nghi: true, luc: t } })]).tin, []);
});

// Cloud sập / cả quán mất mạng: không ai kiểm. Booth đầu tiên sống lại mà báo luôn các booth kia là báo nhầm.
test('việc kiểm bị đứt quãng thì đếm lại từ đầu', () => {
    const d = '2027-01-05T';
    const p1 = (con) => (t) => [may('P1', { luc: nhip(t, [vn(`${d}09:00`), vn(`${d}14:00`)], ...(con ? [[vn(`${d}14:32`), vn(`${d}23:00`)]] : [])), luotCuoi: vn(`${d}13:50`) }), may('P2', { luc: t })];
    for (const con of [true, false]) {
        const dau = chay(vn(`${d}13:30`), vn(`${d}14:00`), p1(con));
        const sau = chay(vn(`${d}14:31`), vn(`${d}15:00`), p1(con), { tt: dau.tt });
        assert.equal(sau.tin.length, con ? 0 : 1, JSON.stringify(sau.tin));
        if (!con) assert.ok(sau.tin[0].luc >= '14:41', sau.tin[0].luc);
    }
});

// Cả quán mất mạng / mất điện: không booth nào gửi nhịp tim, chỉ còn bộ hẹn giờ của Vercel (15-30 phút một lần) kiểm.
test('mọi booth cùng im: lần kiểm theo lịch vẫn báo, không đếm lại từ đầu', () => {
    const d = '2027-01-05T';
    const im = (t) => ['P1', 'P2'].map((id) => may(id, { luc: nhip(t, [vn(`${d}09:00`), vn(`${d}14:00`)]), luotCuoi: vn(`${d}13:50`) }));
    let { tt } = chay(vn(`${d}13:30`), vn(`${d}14:00`), im);
    const tin = [];
    for (const gio of ['14:06', '14:31', '14:58', '15:20']) {
        const kq = tinhCanhBao({ bayGio: vn(d + gio), caiDat: CD, tt, may: im(vn(d + gio)), theoLich: true });
        tt = kq.tt; kq.tin.forEach((chu) => tin.push(`${gio} ${chu.replace(/^\S+ /, '')}`));
    }
    assert.deepEqual(tin, ['14:31 Phòng 1 mất kết nối từ 14:00', '14:31 Phòng 2 mất kết nối từ 14:00']);
    // Bộ hẹn giờ cũng đứng cả tiếng (Vercel / database sập) thì vẫn đếm lại.
    const dau = chay(vn(`${d}13:30`), vn(`${d}14:00`), im).tt;
    assert.deepEqual(tinhCanhBao({ bayGio: vn(`${d}15:10`), caiDat: CD, tt: dau, may: im(vn(`${d}15:10`)), theoLich: true }).tin, []);
});

test('giấy: xuống ngưỡng báo một lần, gần hết báo thêm một lần, thay cuộn rồi mới báo lại', () => {
    const t0 = vn('2027-01-05T13:00');
    const so = [60, 50, 49, 30, 10, 9, 3, null, 2, 700, 690, 51, 50, 49];
    const { tin } = chay(t0, t0 + (so.length - 1) * P, (t) => {
        const n = so[(t - t0) / P];
        return [may('P1', { luc: t, giay: n === null ? null : { con_lai: n } })];
    });
    assert.deepEqual(tin.map((x) => x.chu.replace(/^\S+ /, '')), ['Phòng 1 sắp hết giấy: còn 50 tấm', 'Phòng 1 gần hết giấy: còn 10 tấm', 'Phòng 1 sắp hết giấy: còn 50 tấm']);
});

test('máy in / máy ảnh lỗi liền 3 phút mới báo, hết lỗi báo lại; không biết thì giữ nguyên', () => {
    const t0 = vn('2027-01-05T13:00');
    const in_ = ['', 'Hết giấy', '', 'Hết giấy', 'Hết giấy', 'Hết giấy', undefined, 'Hết giấy', 'Hết giấy', undefined, '', ''];
    const { tin } = chay(t0, t0 + (in_.length - 1) * P, (t) => {
        const k = (t - t0) / P;
        return [may('P1', { luc: t, booth: { nghi: false, luc: t, ...(in_[k] === undefined ? {} : { may_in: in_[k] }), may_anh: k >= 2 ? 'Mất kết nối' : '' } })];
    });
    const chu = tin.map((x) => x.chu);
    assert.equal(chu.filter((c) => /máy in/i.test(c)).length, 2, JSON.stringify(chu));
    assert.match(chu.find((c) => /máy in/i.test(c)), /Phòng 1: máy in lỗi \(Hết giấy\)/);
    assert.match(chu.filter((c) => /máy in/i.test(c))[1], /máy in hoạt động lại/);
    assert.equal(chu.filter((c) => /mất máy ảnh/i.test(c)).length, 1);
});

test('máy in / máy ảnh tắt ngoài giờ mở cửa: không báo', () => {
    const { tin } = chay(vn('2027-01-05T21:50'), vn('2027-01-05T23:00'), (t) => [may('P1', { luc: t, booth: { nghi: false, luc: t, may_in: 'Ngoại tuyến', may_anh: 'Mất kết nối' } })]);
    assert.deepEqual(tin, []);
});

test('tình trạng cũ (không đi cùng nhịp tim mới nhất) không được dùng', () => {
    const t0 = vn('2027-01-05T13:00');
    const { tin } = chay(t0, t0 + 20 * P, (t) => [may('P1', { luc: t, booth: { nghi: false, luc: t0 - 60 * P, may_in: 'Hết giấy' } })]);
    assert.deepEqual(tin, []);
});

test('quán mở qua nửa đêm', () => {
    const cai = docCaiDat({ gio_mo: '17:00', gio_dong: '02:00' });
    const { tin } = chay(vn('2027-01-05T23:00'), vn('2027-01-06T01:30'), (t) => [
        may('P1', { luc: Math.min(t, vn('2027-01-06T00:20')), luotCuoi: vn('2027-01-06T00:10') }), may('P2', { luc: t })], { cai });
    assert.equal(tin.length, 1);
    assert.match(tin[0].chu, /mất kết nối từ 00:20/);
});

test('mở cả ngày (giờ mở = giờ đóng): nửa đêm vẫn báo', () => {
    const cai = docCaiDat({ gio_mo: '00:00', gio_dong: '00:00' });
    const { tin } = chay(vn('2027-01-05T23:00'), vn('2027-01-06T00:40'), (t) => [may('P1', { luc: Math.min(t, vn('2027-01-05T23:40')), luotCuoi: vn('2027-01-05T23:30') }), may('P2', { luc: t })], { cai });
    assert.deepEqual(tin.map((x) => x.luc), ['23:50']);
});

test('mặc định chỉ theo dõi máy có máy in; bật tắt riêng từng máy', () => {
    assert.equal(duocTheoDoi(CD, { id: 'P1', giay: { con_lai: 5 } }), true);
    assert.equal(duocTheoDoi(CD, { id: 'DEV', giay: null }), false);
    const c = docCaiDat({ theo_doi: { P1: false, DEV: true } });
    assert.equal(duocTheoDoi(c, { id: 'P1', giay: { con_lai: 5 } }), false);
    assert.equal(duocTheoDoi(c, { id: 'DEV', giay: null }), true);
});

test('cài đặt lạ thì về mặc định', () => {
    const c = docCaiDat({ gio_mo: '9h', gio_dong: '25:99', giay: 'abc', chats: 'x' });
    assert.deepEqual([c.gio_mo, c.gio_dong, c.giay, c.chats], ['09:00', '22:00', 50, []]);
    assert.equal(docCaiDat({ giay: 0 }).giay, 0);
    assert.equal(docCaiDat(null).giay, 50);
});

test('mã máy trùng tên có sẵn của JavaScript vẫn nhớ trạng thái: mỗi sự cố một tin', () => {
    // Nhịp tim không đăng nhập nên mã máy có thể là bất cứ gì; "__proto__" gán kiểu o[id] = ... thì không được lưu lại.
    for (const id of ['__proto__', 'constructor', 'toString']) {
        let tt = {};
        const tin = [];
        for (let t = vn('2027-01-05T14:00'); t <= vn('2027-01-05T14:20'); t += P) {
            const kq = tinhCanhBao({ bayGio: t, caiDat: CD, tt, may: [may('P1', { id, luc: t, giay: { con_lai: 40 } })] });
            tt = JSON.parse(JSON.stringify(kq.tt)); // như khi đi qua database
            tin.push(...kq.tin);
        }
        assert.equal(tin.length, 1, `${id}: ${tin.length} tin`);
    }
});
