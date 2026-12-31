// Supabase giả cho test API: một máy chủ HTTP nói đủ phần PostgREST + Storage mà api/ và lib/ dùng. API chạy với thư viện
// supabase-js THẬT, nên câu lọc (or, json ->>, is.null...) được dựng y như khi chạy trên cloud. Không ra mạng ngoài.
import http from 'node:http';
import { randomUUID } from 'node:crypto';

export const bang = {};                 // tên bảng -> [dòng]
export const kho = new Map();           // 'bucket/đường dẫn' -> { buf, luc }
export const KHOA_DUY_NHAT = { app_configs: ['key'], payments: ['code'], payment_codes: ['code'], photo_sessions: ['uuid'], rate_limits: ['key'], loyalty_cards: ['phone'], devices: ['device_id'] };
export const tuyChinh = { tre: 0, loiKho: null, loiBang: null, matPhanHoi: null }; // matPhanHoi: ghi xong rồi mới báo lỗi

const layCot = (dong, cot) => {
    const phan = cot.split(/(->>|->)/);
    let v = dong[phan[0]];
    for (let i = 1; i < phan.length; i += 2) {
        v = v == null ? null : v[phan[i + 1]];
        if (phan[i] === '->>') v = v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    return v === undefined ? null : v;
};
const laNgay = (s) => /^\d{4}-\d\d-\d\dT/.test(String(s));
const soSanh = (a, b) => {
    if (laNgay(a) && laNgay(b)) return Date.parse(a) - Date.parse(b);
    if (typeof a === 'number') return a - Number(b);
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};
function khop(dong, cot, bt) {
    let m = /^not\.(.*)$/s.exec(bt);
    if (m) return !khop(dong, cot, m[1]);
    m = /^(\w+)\.(.*)$/s.exec(bt);
    const [, phep, gt] = m;
    const v = layCot(dong, cot);
    if (phep === 'is') return gt === 'null' ? v === null : v === (gt === 'true');
    if (phep === 'in') return gt.slice(1, -1).split(',').map((x) => x.replace(/^"|"$/g, '')).includes(String(v));
    if (v === null) return false;
    if (phep === 'eq') return typeof v === 'boolean' ? String(v) === gt : soSanh(v, gt) === 0;
    if (phep === 'neq') return soSanh(v, gt) !== 0;
    if (phep === 'gt') return soSanh(v, gt) > 0;
    if (phep === 'gte') return soSanh(v, gt) >= 0;
    if (phep === 'lt') return soSanh(v, gt) < 0;
    if (phep === 'lte') return soSanh(v, gt) <= 0;
    if (phep === 'like') return new RegExp(`^${gt.replace(/[%*]/g, '.*')}$`).test(String(v));
    throw new Error(`phép lọc chưa hỗ trợ: ${bt}`);
}
const DANH_RIENG = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);
function loc(dong, q) {
    for (const [k, v] of q) {
        if (DANH_RIENG.has(k)) continue;
        if (k === 'or') {
            const phan = v.slice(1, -1).split(/,(?=[a-z_]+\.)/);
            if (!phan.some((p) => { const i = p.indexOf('.'); return khop(dong, p.slice(0, i), p.slice(i + 1)); })) return false;
        } else if (!khop(dong, k, v)) return false;
    }
    return true;
}
function chon(dong, select) {
    if (!select || select === '*') return structuredClone(dong);
    const kq = {};
    select.split(',').forEach((s) => {
        const [ten, cot] = s.includes(':') ? [s.slice(0, s.indexOf(':')), s.slice(s.indexOf(':') + 1)] : [s.split('->').pop().replace('>', ''), s];
        kq[ten.trim()] = structuredClone(layCot(dong, cot.trim()));
    });
    return kq;
}
const docThan = (req) => new Promise((ok) => { const p = []; req.on('data', (c) => p.push(c)); req.on('end', () => ok(Buffer.concat(p))); });

const may = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const than = await docThan(req);
    let matPhanHoi = false;
    const tra = (s, b) => { if (matPhanHoi) { s = 500; b = { message: 'connection reset' }; } res.writeHead(s, { 'content-type': 'application/json' }); res.end(b === undefined ? '' : JSON.stringify(b)); };
    if (tuyChinh.tre) await new Promise((ok) => setTimeout(ok, Math.random() * tuyChinh.tre));
    try {
        const r = /^\/rest\/v1\/(\w+)/.exec(u.pathname);
        if (r) {
            const ten = r[1];
            const loiBang = tuyChinh.loiBang?.(ten, req.method);
            if (loiBang) return tra(500, typeof loiBang === 'object' ? loiBang : { message: 'connection reset', code: 'X' });
            matPhanHoi = Boolean(tuyChinh.matPhanHoi?.(ten, req.method));
            const ds = (bang[ten] ||= []);
            const mot = String(req.headers.accept || '').includes('vnd.pgrst.object');
            const traDong = String(req.headers.prefer || '').includes('return=representation');
            const gui = (dong, s = 200) => {
                const kq = dong.map((d) => chon(d, u.searchParams.get('select')));
                if (!mot) return tra(s, kq);
                if (kq.length === 1) return tra(s, kq[0]);
                return tra(406, { code: 'PGRST116', details: `The result contains ${kq.length} rows`, message: 'JSON object requested, multiple (or no) rows returned' });
            };
            if (req.method === 'GET' || req.method === 'HEAD') {
                let kq = ds.filter((d) => loc(d, u.searchParams));
                const order = (u.searchParams.get('order') || '').split(',').filter(Boolean).map((o) => o.split('.'));
                kq = [...kq].sort((a, b) => {
                    for (const [c, chieu] of order) { const d = soSanh(a[c] ?? '', b[c] ?? ''); if (d) return chieu === 'desc' ? -d : d; }
                    return 0;
                });
                const off = Number(u.searchParams.get('offset') || 0);
                kq = kq.slice(off, off + Math.min(1000, Number(u.searchParams.get('limit') || 1000)));
                return gui(kq);
            }
            const b = than.length ? JSON.parse(than) : null;
            if (req.method === 'POST') {
                const moi = (Array.isArray(b) ? b : [b]).map((d) => ({ id: randomUUID(), created_at: new Date().toISOString(), ...d }));
                const upsert = String(req.headers.prefer || '').includes('merge-duplicates');
                const ra = [];
                for (const d of moi) {
                    const khoa = KHOA_DUY_NHAT[ten] || [];
                    const trung = ds.find((x) => khoa.some((k) => d[k] != null && x[k] === d[k])
                        || (ten === 'loyalty_log' && d.kind === 'cong' && x.kind === 'cong' && x.session_uuid === d.session_uuid));
                    if (trung && !upsert) return tra(409, { code: '23505', message: 'duplicate key value violates unique constraint' });
                    if (trung) { Object.assign(trung, b); ra.push(trung); } else { ds.push(d); ra.push(d); }
                }
                return traDong ? gui(ra, 201) : tra(201);
            }
            const dinh = ds.filter((d) => loc(d, u.searchParams));
            if (req.method === 'PATCH') { dinh.forEach((d) => Object.assign(d, structuredClone(b))); return traDong ? gui(dinh) : tra(204); }
            if (req.method === 'DELETE') { bang[ten] = ds.filter((d) => !dinh.includes(d)); res.setHeader('content-range', `*/${dinh.length}`); return traDong ? gui(dinh) : tra(204); }
        }
        const p = decodeURIComponent(u.pathname);
        if (p === '/storage/v1/bucket') return tra(200, [{ id: 'tomato', name: 'tomato', public: true }]);
        if (p.startsWith('/storage/v1/bucket/')) return tra(200, { message: 'ok' });
        const viec = req.method === 'GET' ? 'doc' : p.includes('/object/list/') ? 'lietke' : req.method === 'DELETE' ? 'xoa' : 'ghi';
        if (tuyChinh.loiKho?.(viec, p)) return tra(500, { statusCode: '500', error: 'Internal', message: 'storage loi' });
        if (viec === 'lietke') {
            const { prefix, search = '', limit = 100, offset = 0 } = JSON.parse(than);
            const dau = `${p.split('/object/list/')[1]}/${prefix}/`;
            const kq = [...kho.entries()].filter(([k]) => k.startsWith(dau) && !k.slice(dau.length).includes('/') && k.slice(dau.length).includes(search))
                .map(([k, v]) => ({ id: k, name: k.slice(dau.length), created_at: v.luc, updated_at: v.luc }))
                .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
            return tra(200, kq.slice(offset, offset + limit));
        }
        const duong = p.replace(/^\/storage\/v1\/object\/(authenticated\/|public\/)?/, '');
        if (viec === 'doc') {
            const f = kho.get(duong);
            if (!f) return tra(400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
            res.writeHead(200); return res.end(f.buf);
        }
        if (viec === 'xoa') { JSON.parse(than).prefixes.forEach((x) => kho.delete(`${duong}/${x}`)); return tra(200, []); }
        kho.set(duong, { buf: than, luc: new Date().toISOString() });
        return tra(200, { Key: duong });
    } catch (e) {
        console.error('supabase gia:', req.method, req.url, e);
        return tra(500, { message: String(e?.message || e) });
    }
});
await new Promise((ok) => may.listen(0, '127.0.0.1', ok));
may.unref();

process.env.SUPABASE_URL = `http://127.0.0.1:${may.address().port}`;
process.env.SUPABASE_SERVICE_ROLE_KEY = 'khoa-gia';
process.env.AUTH_SECRET = 'bi-mat-test';
process.env.SEPAY_API_KEY = 'khoa-sepay-test';
process.env.ADMIN_USERNAME = 'sep';
process.env.ADMIN_PASSWORD = 'mk-sep';
process.env.CRON_SECRET = 'cron-test';

export function lamMoi() {
    Object.keys(bang).forEach((k) => { delete bang[k]; });
    kho.clear();
    Object.assign(tuyChinh, { tre: 0, loiKho: null, loiBang: null, matPhanHoi: null });
}

/** Gọi handler Vercel với req/res tối thiểu. Trả { status, body }. */
export async function goi(handler, { method = 'POST', body = {}, query = {}, headers = {} } = {}) {
    const res = { h: {}, setHeader(k, v) { this.h[k] = v; }, status(s) { this.s = s; return this; }, json(b) { this.b = structuredClone(b); return this; }, end() { return this; } };
    const req = {
        method, body, query, headers: { 'x-real-ip': '1.2.3.4', ...headers },
        on(e, cb) { if (e === 'data') cb(JSON.stringify(body)); if (e === 'end') cb(); },
    };
    await handler(req, res);
    return { status: res.s, body: res.b, headers: res.h };
}
