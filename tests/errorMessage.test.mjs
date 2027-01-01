// Chữ báo lỗi cho khách và nhân viên (src/utils/errorMessage.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { errorMessage } from '../src/utils/errorMessage.js';

test('mất mạng / quá giờ: hiện câu tiếng Việt của màn đó, không hiện chữ tiếng Anh của axios', async () => {
    const rot = await axios.get('http://127.0.0.1:9/').catch((e) => e);
    assert.ok(rot.isAxiosError);
    assert.equal(errorMessage(rot, 'Chưa đổi được, vui lòng thử lại.'), 'Chưa đổi được, vui lòng thử lại.');
    assert.equal(errorMessage(new axios.AxiosError('timeout of 15000ms exceeded', 'ECONNABORTED'), 'Thử lại.'), 'Thử lại.');
});

test('máy chủ có nói lý do thì hiện đúng lý do đó; lỗi kiểu khác giữ như cũ', () => {
    const tuMayChu = (data) => new axios.AxiosError('Request failed with status code 400', 'ERR_BAD_REQUEST', null, null, { status: 400, data });
    assert.equal(errorMessage(tuMayChu({ message: 'Sai mã PIN.' }), 'x'), 'Sai mã PIN.');
    assert.equal(errorMessage(tuMayChu({ error: { code: 500, message: 'A server error' } }), 'x'), 'A server error');
    assert.equal(errorMessage(tuMayChu('<html>'), 'x'), 'x');
    assert.equal(errorMessage(new Error('Chưa chọn phòng'), 'x'), 'Chưa chọn phòng');
    assert.equal(errorMessage(null, 'x'), 'x');
});
