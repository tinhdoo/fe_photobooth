import { maDuTien } from '../src/utils/chotLuot.js';
import { cheDoLuot, giuManInThem } from '../src/utils/luotDangDo.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { acceptedJob, printImage, requireJob } from '../src/utils/printGuard.js';
import { luuInThem, luuLuotDangDo, layLuotDeKhoiPhuc, xoaLuotDangDo, layTruong, TRUONG_DA_TRA } from '../src/utils/luotDangDo.js';

const mem = new Map();
globalThis.localStorage = { setItem:(k,v)=>mem.set(k,v), getItem:k=>mem.get(k), removeItem:k=>mem.delete(k) };
const stubs = {
    '../lib/supabase.js':'export const getSupabaseAdmin=()=>globalThis.mockDb, handleOptions=()=>false, json=(_,s,d)=>d, methodNotAllowed=()=>null',
    '../lib/auth.js':'export let requireAuth,requireActiveAdmin,checkAccount,hashPassword,verifyPassword,signToken,REMEMBER_TTL_SECONDS,verifyAccountPassword',
    '../lib/tichDiem.js':'export let congDau,doiDiem,nvXem,nvSuaDau,nvXoaPin,adminTongQuan; export const truDauKhiDungMa=()=>{globalThis.used++}',
    '../lib/rateLimit.js':'export let clientIp,docLuot,giayKhoa,chotLuot,cleanupRateLimits',
    'axios':'export default {post:async(_,body)=>globalThis.sent.push(body)}',
    '../config/api':'export const API_URL="",CLOUD_API_URL=""',
};
const hooks=registerHooks({resolve(name,context,next){
    return stubs[name] ? {url:'data:text/javascript,'+encodeURIComponent(stubs[name]),shortCircuit:true} : next(name,context);
}});
const {default:codes}=await import('../api/codes.js');
const {mergeTransactions,listPaymentTransactions}=await import('../api/revenue.js');
const {catLuotCho,guiLaiLuotConKet}=await import('../src/utils/khoDoanhThu.js');
hooks.deregister();

test('stable print key on recovery, clear on leave',()=>{
    const phien=layTruong({printAttemptId:'jobA',paymentStatus:'completed'},TRUONG_DA_TRA);
    luuLuotDangDo({loai:'da_tra',ma:'A',phien});
    assert.equal(layLuotDeKhoiPhuc().phien.printAttemptId,'jobA');
    xoaLuotDangDo();
    assert.equal(layLuotDeKhoiPhuc(),null);
});
test('extra print payment and pending job survive reload',()=>{
    for(const trang of [{buoc:'tra',maLan:'B',dangTra:{cash:20000}},{buoc:'in',maLan:'B',pending:8}]){
        luuInThem({printedSessionId:'A'},trang);
        const {phien}=layLuotDeKhoiPhuc();
        assert.equal(phien.printedSessionId,'A');
        assert.deepEqual(phien.inThemKhoiPhuc,trang);
    }
    xoaLuotDangDo();
});
test('durable revenue replay reuses the payment key once',async()=>{
    globalThis.sent=[];
    catLuotCho('A',{amount:60000});
    await guiLaiLuotConKet();
    await guiLaiLuotConKet();
    assert.equal(sent.length,1);
    assert.equal(sent[0].session_id,'A');
});
test('failed, unconfirmed or foreign jobs cannot count as accepted',()=>{
    for(const status of ['failed',undefined]) assert.throws(()=>requireJob({status,session_uuid:'A'},'A'));
    // Lệnh đang chờ máy in / chờ đối soát: backend đã nhận, khách phải sang được màn mã QR.
    for(const status of ['sent','pending','waiting','review']) requireJob({status,session_uuid:'A'},'A');
    assert.ok(!acceptedJob({status:'sent',session_uuid:'B'},'A'));
    assert.ok(acceptedJob({status:'sent',session_uuid:'A'},'A'));
});
test('broken, missing or hanging assets reject before print',async()=>{
    globalThis.Image=class {
        set src(v){ if(v==='broken') this.onerror(); }
        removeAttribute(){}
    };
    for (const src of [null,'broken','hanging']) await assert.rejects(printImage(src,10));
});
test('QR overpayment survives merging with a late session',async()=>{
    const db={from(){this.thieu=false;return {...this}},select(){return this},eq(){return this},order(){return this},neq(){this.thieu=true;return this},not(){return this},
        range(){return {data:this.thieu?[]:[{id:1,session_id:'A',code:'Q1',amount:60000,received:100000}]}}};
    const payments=await listPaymentTransactions(db);
    assert.equal(payments[0].tien_thua,40000);
    const merged=mergeTransactions(payments,[{id:'A',value:60000,payment_method:'qr'}],[]);
    assert.equal(merged.length,1);
    assert.equal(merged[0].tien_thua,40000);
});
for(const where of ['before','during','none']) test('QR arrives '+where+' voucher claim',async()=>{
    globalThis.used=0;
    let reads=0;
    const row={id:'V',is_used:false,loyalty_phone:'demo'};
    globalThis.mockDb={from(table){this.table=table;return this},select(){return this},
        eq(key){if(this.table==='payments' && key==='status'){
            reads++;
            return {data:where==='before'||where==='during'&&reads>1?[{code:'Q',received:60000}]:[]};
        }return this},update(fields){Object.assign(row,fields);return this},maybeSingle(){return {data:{...row}}}};
    const result=await codes({method:'POST',body:{action:'use',session_id:'A',id:'V',due:60000,check_qr:true}},{});
    assert.ok(result.success);
    assert.equal(row.is_used,where==='none');
    assert.equal(used,where==='none'?1:0);
});

test('event toggle waits for the next customer',()=>{
    for(const active of [true,false]){
        for(const step of [1.5,2,2.5,3,3.5,4,5,6,7,8]) assert.equal(cheDoLuot(step,active,!active),active);
        assert.equal(cheDoLuot(1,active,!active),!active);
    }
});
test('covered voucher resumes only after devices recover',()=>{
    const state={voucher:{value:60000},remainingAmount:0};
    assert.equal(maDuTien({...state,blocked:true}),false);
    assert.equal(maDuTien({...state,pendingBill:true}),false);
    assert.equal(maDuTien({...state,processing:true}),false);
    assert.equal(maDuTien(state),true);
});
test('do not auto leave while staff reconcile a paid reprint',()=>{
    assert.equal(giuManInThem({buoc:'in',loi:'review'},()=>false),true);
    assert.equal(giuManInThem({buoc:'tra'},()=>true),true);
    assert.equal(giuManInThem(null,()=>false),false);
});
