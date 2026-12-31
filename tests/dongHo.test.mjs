import test from 'node:test';
import assert from 'node:assert/strict';
import { taoDongHo } from '../src/utils/dongHo.js';

const chay = (d, giay) => { let het = 0; for (let i = 0; i < giay; i += 1) if (d.nhip()) het += 1; return het; };

test('giờ chặng trước dùng không hết cộng sang chặng sau', () => {
    const d = taoDongHo();
    d.batDau();
    d.vaoChang('chup', 60);
    chay(d, 20);
    assert.equal(d.conLai(), 40);
    d.vaoChang('chon', 30);
    assert.equal(d.conLai(), 70);
});

test('quay lại chặng cũ (chụp lại) không được thêm giờ', () => {
    const d = taoDongHo();
    d.batDau();
    d.vaoChang('chup', 60);
    d.vaoChang('chon', 30);
    d.vaoChang('chup', 60);
    assert.equal(d.conLai(), 90);
});

test('hết giờ: báo đúng một lần, đứng ở 0, chặng sau vẫn nhận đủ giờ của nó', () => {
    const d = taoDongHo();
    d.batDau();
    d.vaoChang('chup', 5);
    assert.equal(chay(d, 4), 0);
    assert.equal(d.hetGio(), false);
    assert.equal(chay(d, 10), 1);
    assert.equal(d.hetGio(), true);
    assert.equal(d.conLai(), 0);
    d.vaoChang('chon', 30);
    assert.equal(d.hetGio(), false);
    assert.equal(d.conLai(), 30);
});

test('máy ảnh hỏng, nhân viên bấm Thử chụp lại: có nguyên giờ của chặng tính từ lúc bấm', () => {
    const d = taoDongHo();
    d.batDau();
    d.vaoChang('chup', 5);
    chay(d, 5);
    d.themGio(60);
    assert.equal(d.hetGio(), false);
    assert.equal(d.conLai(), 60);
});

test('chưa vào lượt thì không có giờ và không hết giờ; vào chặng lúc đó cũng không tính', () => {
    const d = taoDongHo();
    d.vaoChang('chup', 60);
    assert.equal(d.conLai(), 0);
    assert.equal(d.hetGio(), false);
    d.batDau();
    d.vaoChang('chup', 60);
    assert.equal(d.conLai(), 60);
});

test('lượt khôi phục sau khi tải lại trang: trừ phần giờ đã dùng', () => {
    const d = taoDongHo();
    d.batDau(45);
    d.vaoChang('chup', 60);
    assert.equal(d.conLai(), 15);
});

test('lượt khôi phục ở bước chọn ảnh còn nhiều giờ hơn giờ của chặng: số âm là cộng thêm', () => {
    const d = taoDongHo();
    d.batDau(-30);
    d.vaoChang('chon', 60);
    assert.equal(d.conLai(), 90);
    chay(d, 90);
    assert.equal(d.hetGio(), true);
});

test('số giây đã dùng đọc được để cất cùng lượt, kể cả lúc đồng hồ chưa chạy lại', () => {
    const d = taoDongHo(45);
    assert.equal(d.daChay(), 45);
    assert.equal(d.conLai(), 0);
    d.batDau(10);
    d.vaoChang('chup', 60);
    chay(d, 3);
    assert.equal(d.daChay(), 13);
});

test('đồng hồ trên màn được báo mỗi giây; gỡ ra thì thôi', () => {
    const d = taoDongHo();
    d.batDau();
    d.vaoChang('chup', 60);
    const thay = [];
    const go = d.theoDoi(() => thay.push(d.conLai()));
    chay(d, 3);
    go();
    chay(d, 3);
    assert.deepEqual(thay, [59, 58, 57]);
});
