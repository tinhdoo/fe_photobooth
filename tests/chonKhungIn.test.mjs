// Khách bấm Quay lại từ Khung & in rồi vào lại: giữ lựa chọn cũ khi nó còn đúng.
import test from 'node:test';
import assert from 'node:assert/strict';
import { docLuaChon } from '../src/utils/chonKhungIn.js';

const GIUA = { x: 0.5, y: 0.5 };
const luu = {
    boCuc: 'grid_4_vertical', mau: 'sepia', khung: 'k2', anh: ['a', 'b', 'c', 'd'],
    viTri: [{ x: 0.1, y: 0.2 }, { x: 0.9, y: 0.5 }, GIUA, GIUA, GIUA],
};

test('chưa từng chọn gì thì không có gì để giữ', () => {
    assert.deepEqual(docLuaChon(undefined, 'grid_4_vertical', ['a']), {});
});

test('đổi bố cục thì bỏ hết lựa chọn cũ', () => {
    assert.deepEqual(docLuaChon(luu, 'strip_4', ['a', 'b', 'c', 'd']), {});
});

test('vẫn những tấm đó thì giữ nguyên filter, khung và vị trí ảnh', () => {
    const cu = docLuaChon(luu, 'grid_4_vertical', ['a', 'b', 'c', 'd']);
    assert.equal(cu.mau, 'sepia');
    assert.equal(cu.khung, 'k2');
    assert.deepEqual(cu.viTri, luu.viTri);
});

test('tấm vừa chụp lại hoặc đổi chỗ thì về giữa, tấm khác giữ chỗ đã kéo', () => {
    const cu = docLuaChon(luu, 'grid_4_vertical', ['moi', 'b', 'c', 'd']);
    assert.deepEqual(cu.viTri[0], GIUA);
    assert.deepEqual(cu.viTri[1], { x: 0.9, y: 0.5 });
    assert.equal(cu.viTri.length, luu.viTri.length);
});
