import test from 'node:test';
import assert from 'node:assert/strict';
import { theoDoiCanon } from '../src/utils/theoDoiCanon.js';

const flush = () => new Promise(resolve => setImmediate(resolve));

test('Canon: lần đầu chờ 22 s mới báo, block stale frames, recover and cancel', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let fresh = false;
    t.mock.method(globalThis, 'fetch', async () => ({
        ok: true, json: async () => ({ mat: false, phien_mo: true, frame_fresh: fresh })
    }));
    const states = [];
    const stop = theoDoiCanon(value => states.push(value));
    await flush();
    const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
    for (let i = 0; i < 29; i++) await tick(750); // 21750
    await tick(249);
    assert.deepEqual(states, [null]);
    await tick(1); // 22000
    assert.deepEqual(states, [null, true]);
    fresh = true;
    await tick(500);
    assert.equal(states.at(-1), false);
    // Đã có hình: mất hình không về null (null chặn thanh toán ngay), chỉ báo true khi mất liền 10 s.
    fresh = false;
    await tick(3000); // t=13500: lần hỏi hỏng đầu tiên
    assert.equal(states.at(-1), false);
    for (let i = 0; i < 13; i++) await tick(750); // t=23250
    assert.equal(states.at(-1), false);
    await tick(250); // t=23500
    assert.equal(states.at(-1), true);
    fresh = true;
    await tick(500); // t=24000
    assert.equal(states.at(-1), false);
    assert.equal(states.indexOf(null, 1), -1);
    assert.equal(states.filter(x => x === true).length, 2);
    stop();
    const n = states.length;
    await tick(12000);
    assert.equal(states.length, n);
});

test('Canon: live view khựng vài giây sau khi đã có hình không chặn khách', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let fresh = true;
    t.mock.method(globalThis, 'fetch', async () => ({
        ok: true, json: async () => ({ mat: false, phien_mo: true, frame_fresh: fresh })
    }));
    const states = [];
    const stop = theoDoiCanon(value => states.push(value));
    await new Promise(resolve => setImmediate(resolve));
    const tick = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
    assert.equal(states.at(-1), false);
    fresh = false;
    await tick(3000);
    await tick(750);
    fresh = true;
    await tick(750);
    await tick(12000);
    assert.deepEqual([...new Set(states)], [null, false]);
    stop();
});

test('Canon: leaving during startup cancels warning and ignores late response', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(globalThis, 'fetch', async () => ({ok:true,json:async()=>({mat:false})}));
    const states = [];
    const stop = theoDoiCanon(v => states.push(v));
    stop();
    await flush();
    t.mock.timers.tick(11000);
    assert.deepEqual(states,[null]);
});
