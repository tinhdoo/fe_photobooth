import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { ghiNhanQR, tongKet, mayInSanSang, mayAnhSanSang } from '../src/utils/chotLuot.js';
import { hoiTrangThaiMayAnh } from '../src/utils/lenhMayAnh.js';

test('Canon offline, stale frame and reconnect', async t => {
    t.mock.method(globalThis, 'fetch', async () => { throw Error('offline'); });
    assert.equal(mayAnhSanSang(await hoiTrangThaiMayAnh('mock')), false);
    for (const status of [{}, {connected:false}, {mat:false,frame_fresh:false}, {mat:false,phien_mo:false}, {mat:false,connected:true}]) {
        fetch.mock.mockImplementation(async () => ({ok:true,json:async()=>status}));
        assert.equal(mayAnhSanSang(await hoiTrangThaiMayAnh('mock')),status.connected === true);
    }
});
test('printer must explicitly report ready', () => {
    for(const x of [null,{},false,{ready:false},{ready:'true'}]) assert.equal(mayInSanSang(x),false);
    assert.equal(mayInSanSang({ready:true}),true);
});
test('overpayment and duplicate delivery', () => {
    const orders=[{code:'A',amount:60000}];
    assert.ok(ghiNhanQR(orders,'A',100000));
    assert.ok(!ghiNhanQR(orders,'A',60000));
    assert.ok(!ghiNhanQR(orders,'B',50000));
    assert.equal(tongKet(60000,0,orders).tienThua,40000);
});
test('cash and second QR arriving during voucher request', () => {
    const orders=[{code:'A',amount:20000},{code:'B',amount:40000}];
    const voucher={value:40000};
    ghiNhanQR(orders,'A',20000);
    assert.equal(tongKet(60000,0,orders,voucher).activeVoucherValue,40000);
    ghiNhanQR(orders,'B',40000);
    const end=tongKet(60000,10000,orders,voucher);
    assert.equal(end.activeVoucherValue,0);
    assert.equal(end.phuongThuc,'cash+qr');
    assert.equal(end.tienThua,10000);
});
const stubs = {
    'axios':'export default globalThis.mockPrint',
    '../config/api':'export const API_URL="", CLOUD_API_URL=""',
    './deviceId':'export const getDeviceId=()=>1',
    './pricing':'export const getCurrentPricing=()=>0',
    '../lib/supabase.js':'export const getSupabaseAdmin=()=>globalThis.mockDb, handleOptions=()=>false, json=(_,s,d)=>d, methodNotAllowed=()=>null',
};
const hooks=registerHooks({resolve(name,context,next){
    return stubs[name] ? {url:'data:text/javascript,'+encodeURIComponent(stubs[name]),shortCircuit:true} : next(name,context);
}});
globalThis.mockPrint={};
const {guiLenhInThem}=await import('../src/utils/inThem.js');
const {default:handler}=await import('../api/sepay-orders.js');
hooks.deregister();
test('status API exposes real receipt without raw payload', async () => {
    globalThis.mockDb={from(){return this},select(){return this},eq(){return this},maybeSingle(){return {data:{code:'ABC123',status:'paid',raw_payload:{transfer:{transferAmount:100000}}}}}};
    const res=await handler({method:'GET',query:{code:'ABC123'}},{setHeader(){}});
    assert.equal(res.received,100000);
    assert.ok(!('raw_payload' in res));
});
test('only sent succeeds, no resubmission on check', async () => {
    for(const status of ['pending','waiting','review','failed','sent']){
        mockPrint.post=async()=>({data:{job:{id:5,status}}});
        const call=guiLenhInThem({choToiDa:0});
        if(status==='sent') assert.equal((await call).job.status,'sent');
        else await assert.rejects(call,e=>status==='failed'?e.inHong:e.pending===5);
    }
    mockPrint.post=()=>assert.fail('duplicate');
    await assert.rejects(guiLenhInThem({jobIdCu:5,choToiDa:0}),e=>e.pending===5);
});
