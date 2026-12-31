// PIN nhân viên trên booth (src/utils/pinNhanVien.js): hỏi cloud lần đầu, nhớ lại, mất mạng vẫn mở được.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const mem = new Map();
globalThis.localStorage = { setItem: (k, v) => mem.set(k, v), getItem: (k) => mem.get(k) ?? null, removeItem: (k) => mem.delete(k) };
globalThis.hoi = 0;
const STUB = {
    axios: 'export default { post: async (_, b) => { globalThis.hoi += 1; return { data: globalThis.cloud(b.pin) }; } }',
    '../config/api': 'export const CLOUD_API_URL="https://cloud.test"',
    './tenant': 'export const tenantHeader=()=>({})',
    './deviceId': 'export const getDeviceId=()=>"MAY-1"',
};
const moc = registerHooks({ resolve: (ten, nguCanh, tiep) => (STUB[ten] ? { url: `data:text/javascript,${encodeURIComponent(STUB[ten])}`, shortCircuit: true } : tiep(ten, nguCanh)) });
const { kiemPin, soChuPin } = await import('../src/utils/pinNhanVien.js');
moc.deregister();
const loiMang = () => { throw new Error('Network Error'); };
const biKhoa = () => { throw Object.assign(new Error('429'), { response: { status: 429, data: { error: 'Thử lại sau 5 phút.' } } }); };
const dung = async (c, p) => (await kiemPin(c, p)).dung;

test('chưa đổi PIN: so tại máy, không hỏi cloud', async () => {
    globalThis.cloud = loiMang;
    assert.equal(await dung({ staff_pin: '1357' }, '1357'), true);
    assert.equal(await dung({ staff_pin: '1357', pin_nv: '' }, '2468'), false);
    assert.equal(globalThis.hoi, 0);
});

test('đã đổi PIN: hỏi cloud tới khi đúng một lần, sau đó tự kiểm kể cả khi mất mạng', async () => {
    const c = { staff_pin: '1357', pin_nv: 'v1:6' };
    assert.equal(soChuPin(c), 6);
    globalThis.cloud = (p) => ({ dung: p === '246810', v: 'v1:6' });
    assert.equal(await dung(c, '1357'), false); // PIN cũ hết tác dụng
    assert.equal(await dung(c, '246810'), true);
    const dem = globalThis.hoi;
    globalThis.cloud = loiMang;
    assert.equal(await dung(c, '246810'), true);
    assert.equal(await dung(c, '1357'), false);
    assert.equal(globalThis.hoi, dem);
    assert.ok(!JSON.stringify([...mem]).includes('246810'));
});

test('PIN đổi lần nữa: có mạng thì theo PIN mới, mất mạng thì nhận PIN đã dùng trước đó', async () => {
    const c = { staff_pin: '1357', pin_nv: 'v2:4' };
    globalThis.cloud = loiMang;
    assert.equal(await dung(c, '246810'), true);
    assert.equal(await dung(c, '1357'), false);
    globalThis.cloud = biKhoa;
    assert.deepEqual(await kiemPin(c, '246810'), { dung: false, loi: 'Thử lại sau 5 phút.' });
    globalThis.cloud = (p) => ({ dung: p === '9753', v: 'v2:4' });
    assert.equal(await dung(c, '246810'), false);
    assert.equal(await dung(c, '9753'), true);
});
