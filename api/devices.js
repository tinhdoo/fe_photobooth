import { getSupabaseAdmin, handleOptions, json } from '../lib/supabase.js';
import { requireActiveAdmin } from '../lib/auth.js';
import { suaDongCauHinh } from '../lib/cauHinh.js';
import { docHet } from '../lib/docHet.js';
import { kiemCanhBao, catTinhTrangBooth, xemCanhBao, suaCanhBao } from '../lib/canhBaoCloud.js';

// Tính năng bật RIÊNG từng máy (máy có máy không), lưu ở app_configs key='device_features' (JSON, không đổi
// schema) dạng { [device_id]: { id_photo: true } }. Nhịp tim trả về cho booth; admin bật/tắt ở trang Thiết bị.
//   id_photo: hiện lựa chọn "Ảnh thẻ" ở màn chọn chế độ. Mặc định TẮT (máy không có thì bỏ luôn màn chọn chế độ).
//   remote_dt: màn Chuẩn bị hiện QR để khách bấm chụp bằng điện thoại (src/remote/). Mặc định TẮT.
async function readFeatures(supabase) {
    const { data, error } = await supabase
        .from('app_configs').select('config').eq('key', 'device_features').maybeSingle();
    if (error) throw error;
    return (data?.config && typeof data.config === 'object' && !Array.isArray(data.config)) ? data.config : {};
}
const idPhotoOf = (features, deviceId) => features?.[deviceId]?.id_photo === true;
const remoteOf = (features, deviceId) => features?.[deviceId]?.remote_dt === true;

// Độ mượt từng máy: gộp meta_data.do_muot của các lượt N ngày gần nhất (booth >= 0.0.32, src/utils/doMuot.js).
// Độ trễ chạm gửi lên dạng biểu đồ tần suất theo ROI_TRE (phải khớp doMuot.js) -> cộng dồn chính xác giữa các lượt.
const ROI_TRE = [16, 32, 50, 75, 100, 150, 200, 300, 500, 1000, 2000];
const TOI_DA_MAU = 3000;

function phanViBieuDo(h, q, max) {
    const n = h.reduce((a, x) => a + x, 0);
    if (!n) return null;
    const can = Math.ceil(q * n);
    let tich = 0;
    for (let i = 0; i < h.length; i++) {
        tich += h[i];
        if (tich >= can) return i < ROI_TRE.length ? ROI_TRE[i] : Math.max(max || 0, 2001);
    }
    return null;
}
function tomTatSo(ds) {
    if (!ds.length) return null;
    const s = [...ds].sort((a, b) => a - b);
    const p = (q) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
    return { n: s.length, p50: p(0.5), p95: p(0.95), max: s[s.length - 1] };
}

async function tongHopDoMuot(supabase, ngayRaw) {
    const ngay = Math.min(30, Math.max(1, parseInt(ngayRaw, 10) || 7));
    const tu = new Date(Date.now() - ngay * 86400000).toISOString();
    const data = await docHet((dau, cuoi) => supabase
        .from('photo_sessions')
        .select('created_at, may:meta_data->>device_id, dm:meta_data->do_muot')
        .gte('created_at', tu)
        .not('meta_data->do_muot', 'is', null)
        .order('created_at', { ascending: false })
        .range(dau, cuoi));

    const rong = () => new Array(ROI_TRE.length + 1).fill(0);
    const may = {};
    const lay = (id) => (may[id] ||= { luot: 0, luot_loi: 0, bo_do: 0, h: rong(), max: 0, buoc: {}, tg: {}, dem: {}, tt: {}, pc: null, dung: 0, loi_gan: [] });
    const chu = (x, n) => (x == null ? null : String(x).slice(0, n));
    const so = (x) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Number(x) : null);
    const cong = (m, dm, luc) => {
        for (const [b, o] of Object.entries(dm.buoc || {})) {
            if (!o || typeof o !== 'object') continue;
            const mb = (m.buoc[b] ||= { h: rong(), max: 0, dung: 0 });
            if (Array.isArray(o.h)) {
                o.h.slice(0, ROI_TRE.length + 1).forEach((x, i) => { const v = so(x) || 0; m.h[i] += v; mb.h[i] += v; });
            }
            const mx = so(o.max) || 0;
            mb.max = Math.max(mb.max, mx);
            m.max = Math.max(m.max, mx);
            const d = so(o.dung) || 0;
            mb.dung += d;
            m.dung += d;
        }
        const tg = { ...(dm.tg || {}) };
        if (dm.them && typeof dm.them === 'object') {
            if (so(dm.them.luu_ms) != null) tg.luu = [dm.them.luu_ms];
            if (so(dm.them.tai_nen_ms) != null) tg.tai_nen = [dm.them.tai_nen_ms];
        }
        for (const [ten, ds] of Object.entries(tg)) {
            if (!Array.isArray(ds)) continue;
            const dich = (m.tg[ten] ||= []);
            for (const x of ds) if (so(x) != null && dich.length < TOI_DA_MAU) dich.push(Number(x));
        }
        for (const [ten, x] of Object.entries(dm.dem || {})) {
            if (so(x) != null) m.dem[ten] = (m.dem[ten] || 0) + Number(x);
        }
        // Thông tin dạng chữ (vd. ve_chinh_anh: gpu/cpu) -> đếm số lượt theo từng giá trị.
        for (const [ten, x] of Object.entries(dm.tt && typeof dm.tt === 'object' ? dm.tt : {})) {
            const g = chu(x, 40);
            if (!g) continue;
            const o = (m.tt[chu(ten, 40)] ||= {});
            o[g] = (o[g] || 0) + 1;
        }
        // Cấu hình máy (booth >= 0.0.35): lấy lượt mới nhất (data xếp mới -> cũ).
        if (!m.pc && dm.pc && typeof dm.pc === 'object') {
            m.pc = { gpu: chu(dm.pc.gpu, 120), cpu: so(dm.pc.cpu), ram: so(dm.pc.ram), man: chu(dm.pc.man, 30) };
        }
        for (const l of Array.isArray(dm.loi) ? dm.loi : []) {
            m.loi_gan.push({ luc, b: String(l?.b || ''), m: String(l?.m || ''), t: String(l?.t || '').slice(0, 120) });
        }
    };

    for (const row of data || []) {
        const dm = row.dm;
        if (!dm || typeof dm !== 'object') continue;
        const m = lay(row.may || '?');
        m.luot += 1;
        if (Array.isArray(dm.loi) && dm.loi.length) m.luot_loi += 1;
        cong(m, dm, row.created_at);
        // Lượt hỏng / bỏ dở trước đó (không lên cloud được) gửi kèm lượt này.
        for (const t of Array.isArray(dm.truoc) ? dm.truoc : []) {
            if (!t || typeof t !== 'object') continue;
            if (!t.sau_luu) m.bo_do += 1;
            cong(m, t, t.luc || row.created_at);
        }
    }

    const ra = {};
    for (const [id, m] of Object.entries(may)) {
        const buoc = {};
        for (const [b, o] of Object.entries(m.buoc)) {
            const n = o.h.reduce((a, x) => a + x, 0);
            buoc[b] = { n, p95: phanViBieuDo(o.h, 0.95, o.max), max: o.max, dung: o.dung };
        }
        const tg = {};
        for (const [ten, ds] of Object.entries(m.tg)) tg[ten] = tomTatSo(ds);
        ra[id] = {
            luot: m.luot,
            luot_loi: m.luot_loi,
            bo_do: m.bo_do,
            cham: { n: m.h.reduce((a, x) => a + x, 0), p50: phanViBieuDo(m.h, 0.5, m.max), p95: phanViBieuDo(m.h, 0.95, m.max), max: m.max },
            dung: m.dung,
            buoc,
            tg,
            dem: m.dem,
            tt: m.tt,
            pc: m.pc,
            loi_gan: m.loi_gan.sort((a, b) => String(b.luc).localeCompare(String(a.luc))).slice(0, 20),
        };
    }
    return { ngay, may: ra };
}

// Lúc booth ĐỌC số giấy (booth >= 0.0.39 gửi paper_luc). Số giấy có thể là số đọc từ 10 phút trước; đóng dấu lúc nhận
// nhịp tim thì trang Doanh thu hiện số cũ như số mới. Giờ lạ (sai định dạng, tương lai, quá 1 ngày) -> lúc nhận.
// Báo cáo booth gửi không đăng nhập -> chỉ nhận đúng kiểu (số nguyên trong khoảng, ngày YYYY-MM-DD). Trước đây lưu nguyên
// giá trị gửi lên (object / chuỗi dài tuỳ ý) vào app_configs rồi hiện ở trang Thiết bị.
const soNguyenTrong = (v, max) => {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
};
function lamSachBaoCao(body, now) {
    const ngay = String(body?.business_date || '');
    return {
        paper_remaining: soNguyenTrong(body?.paper_remaining, 100000),
        cash_total: soNguyenTrong(body?.cash_total, 1e10) ?? 0,
        cash_count: soNguyenTrong(body?.cash_count, 1e6) ?? 0,
        business_date: /^\d{4}-\d{2}-\d{2}$/.test(ngay) ? ngay : null,
        reported_at: now,
    };
}

const lucDocGiay = (luc, now) => {
    if (typeof luc !== 'string' || luc.length > 40) return now;
    const t = Date.parse(luc);
    const nhan = Date.parse(now);
    if (!Number.isFinite(t) || t > nhan + 60000 || t < nhan - 86400000) return now;
    return new Date(t).toISOString();
};

export default async function handler(req, res) {
    if (handleOptions(req, res)) return;

    try {
        const supabase = getSupabaseAdmin();

        if (req.method === 'POST') {
            const action = String(req.body?.action || req.query?.action || '').trim();

            // Booth gửi báo cáo cuối ngày (giấy còn + tiền mặt) lúc khởi động. Mỗi máy MỘT dòng app_configs
            // 'report:<device_id>' (như 'paper:'): trước đây cả JSON chung 'booth_reports' bị đọc-sửa-ghi, hai booth bật
            // cùng lúc thì báo cáo của một máy bị ghi đè mất. Dòng chung cũ vẫn được đọc (dữ liệu trước bản này).
            if (action === 'report') {
                const deviceId = String(req.body?.device_id || req.body?.deviceId || '').trim();
                if (!deviceId) return json(res, 400, { error: 'Missing device_id' });
                // Chỉ máy đã có trong danh sách thiết bị (đã gửi nhịp tim): không cho tạo dòng 'report:<id>' tuỳ ý.
                const { data: daCo } = await supabase.from('devices').select('device_id').eq('device_id', deviceId).maybeSingle();
                if (!daCo) return json(res, 404, { error: 'Unknown device' });
                const now = new Date().toISOString();
                const { error: rErr } = await supabase.from('app_configs').upsert(
                    {
                        key: `report:${deviceId.slice(0, 120)}`,
                        config: lamSachBaoCao(req.body, now),
                        updated_at: now,
                    },
                    { onConflict: 'key' }
                );
                if (rErr) throw rErr;
                return json(res, 200, { success: true });
            }

            // Cảnh báo sự cố về điện thoại: giờ mở cửa, ngưỡng giấy, người nhận Telegram.
            if (action === 'canh-bao') {
                if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
                return await suaCanhBao(req, res, supabase);
            }

            if (action !== 'heartbeat') {
                return json(res, 400, { error: 'Invalid action' });
            }

            const deviceId = String(req.body?.deviceId || req.body?.device_id || '').trim();
            const name = String(req.body?.name || '').trim();

            if (!deviceId) return json(res, 400, { error: 'Missing deviceId' });

            const now = new Date().toISOString();

            // Ghi nhớ MÁY nào (hostname) đã gửi nhịp tim với device_id này, chạy từ thư mục nào, bản nào.
            // Lưu ở app_configs key='booth_machines' (JSON, không đổi schema) dạng
            //   { [device_id]: { [hostname]: { install_dir, version, first_seen, last_seen } } }
            // Chỉ ghi khi có gì thay đổi ngoài last_seen quá 10 phút -> gần như chỉ 1 lần/lần khởi động.
            // Một device_id mà có >= 2 hostname = hai máy cùng mã -> Doanh thu cảnh báo đỏ.
            const machine = req.body?.machine;
            if (machine && typeof machine === 'object' && String(machine.hostname || '').trim()) {
                try {
                    const host = String(machine.hostname).trim().slice(0, 80);
                    const installDir = String(machine.install_dir || '').slice(0, 260);
                    const version = String(machine.version || '').slice(0, 40);
                    // Một dòng chung cho mọi máy: đọc hỏng thì thôi (nhịp sau ghi), không ghi đè danh sách của máy khác.
                    await suaDongCauHinh(supabase, 'booth_machines', (all) => {
                        const cuaMay = (all[deviceId] && typeof all[deviceId] === 'object') ? all[deviceId] : {};
                        const prev = cuaMay[host] || null;
                        const stale = !prev || (Date.now() - new Date(prev.last_seen || 0).getTime()) > 10 * 60 * 1000;
                        if (!stale && prev.install_dir === installDir && prev.version === version) return null;
                        return {
                            ...all,
                            [deviceId]: {
                                ...cuaMay,
                                [host]: { install_dir: installDir, version, first_seen: prev?.first_seen || now, last_seen: now },
                            },
                        };
                    });
                } catch (mErr) {
                    console.warn('booth_machines update failed:', mErr?.message || mErr);
                }
            }
            // SỐ GIẤY CÒN LẠI theo nhịp tim (booth >= 0.0.39 gửi paper_remaining mỗi phút, lấy từ số backend đã đọc
            // sẵn). Trước đây chỉ có báo cáo lúc bật máy -> trang Doanh thu hiện số buổi sáng cả ngày, hay '--'.
            // Mỗi máy MỘT dòng riêng (key 'paper:<device_id>'), không ghi chung JSON booth_reports: 3 booth đọc-sửa-ghi
            // cùng một JSON mỗi phút thì giẫm lên nhau, mất báo cáo tiền mặt của máy khác.
            const paper = req.body?.paper_remaining;
            if (Number.isInteger(paper) && paper >= 0 && paper <= 100000) {
                try {
                    const { error: pErr } = await supabase.from('app_configs').upsert(
                        { key: `paper:${deviceId.slice(0, 120)}`, config: { con_lai: paper, luc: lucDocGiay(req.body?.paper_luc, now) }, updated_at: now },
                        { onConflict: 'key' }
                    );
                    if (pErr) console.warn('paper update failed:', pErr.message);
                } catch (e) {
                    console.warn('paper update failed:', e?.message || e);
                }
            }
            const payload = {
                device_id: deviceId,
                last_active: now,
                updated_at: now,
            };

            // Tên chỉ đặt khi ĐĂNG KÝ LẦN ĐẦU (row chưa có tên). KHÔNG cho heartbeat ghi đè tên đã
            // đặt từ dashboard: booth gửi heartbeat 60s/lần kèm tên mặc định "Máy Chụp 1", nếu đè
            // thì tên vừa đổi ở dashboard sẽ bị kéo về "Máy Chụp 1" sau ≤60s. Dashboard (PUT) là nguồn
            // đặt tên duy nhất có thẩm quyền.
            if (name) {
                const { data: existing, error: tenLoi } = await supabase
                    .from('devices')
                    .select('name')
                    .eq('device_id', deviceId)
                    .maybeSingle();
                if (!tenLoi && !existing?.name) payload.name = name; // đọc hỏng không phải là chưa có tên
            }

            const { data, error } = await supabase
                .from('devices')
                .upsert(payload, { onConflict: 'device_id' })
                .select()
                .single();

            if (error) throw error;
            // Booth đang sống canh giúp các booth khác. Hỏng / chậm ở đây không được đụng tới nhịp tim.
            try {
                await catTinhTrangBooth(supabase, deviceId, req.body, now);
                await kiemCanhBao(supabase);
            } catch (cErr) { console.warn('canh-bao failed:', cErr?.message || cErr); }
            // Đọc hỏng -> không trả hai cờ này: booth giữ giá trị lần trước, kẻo Ảnh thẻ tự tắt.
            let features = null;
            try { features = await readFeatures(supabase); } catch (fErr) { console.warn('device_features read failed:', fErr?.message || fErr); }
            return json(res, 200, {
                ...data,
                ...(features ? { id_photo: idPhotoOf(features, deviceId), remote_dt: remoteOf(features, deviceId) } : {}),
                mode: data.mode || 'payment',
                name: data.name || `Máy ${deviceId.slice(-6).toUpperCase()}`,
            });
        }

        if (req.method === 'PUT') {
            // Đổi tên / chế độ booth: CHỈ admin. Chế độ 'event' = khách bỏ qua thanh toán, nên trước đây để
            // mở (cho nút gạt trên kiosk, gửi không token) là ai biết id cũng bật được chụp miễn phí.
            // Từ 2026-10-03 đổi chế độ ở trang Cài đặt trên cloud; nút gạt trên booth (<= 0.0.19) bị
            // từ chối và nhịp tim kéo booth về chế độ trên cloud trong <= 60 s.
            if (!(await requireActiveAdmin(req, res, supabase))) return undefined;

            const id = req.body?.id || req.query?.id;
            if (!id) return json(res, 400, { error: 'Missing device id' });

            const updates = {
                updated_at: new Date().toISOString(),
            };

            const hasName = typeof req.body?.name === 'string';
            const mode = req.body?.mode;
            if (mode !== undefined && mode !== 'event' && mode !== 'payment') {
                return json(res, 400, { error: 'Invalid mode' });
            }
            const idPhoto = req.body?.id_photo;
            if (idPhoto !== undefined && typeof idPhoto !== 'boolean') {
                return json(res, 400, { error: 'Invalid id_photo' });
            }
            const remoteDt = req.body?.remote_dt;
            if (remoteDt !== undefined && typeof remoteDt !== 'boolean') {
                return json(res, 400, { error: 'Invalid remote_dt' });
            }

            if (hasName) updates.name = req.body.name.trim();
            if (typeof mode === 'string') updates.mode = mode;

            const { data, error } = await supabase
                .from('devices')
                .update(updates)
                .eq('id', id)
                .select()
                .single();

            if (error) throw error;

            let features = null;
            if (typeof idPhoto === 'boolean' || typeof remoteDt === 'boolean') {
                // Một dòng chung cho mọi máy: đọc hỏng thì báo lỗi chứ không ghi đè, hai người sửa hai máy cùng lúc không mất của nhau.
                features = await suaDongCauHinh(supabase, 'device_features', (tatCa) => ({
                    ...tatCa,
                    [data.device_id]: {
                        ...tatCa[data.device_id],
                        ...(typeof idPhoto === 'boolean' ? { id_photo: idPhoto } : {}),
                        ...(typeof remoteDt === 'boolean' ? { remote_dt: remoteDt } : {}),
                    },
                }));
                if (!features) throw new Error('Thiếu bảng app_configs');
            } else {
                try { features = await readFeatures(supabase); } catch { features = {}; }
            }
            return json(res, 200, { ...data, id_photo: idPhotoOf(features, data.device_id), remote_dt: remoteOf(features, data.device_id) });
        }

        if (req.method === 'DELETE') {
            if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
            const id = req.body?.id || req.query?.id;
            if (!id) return json(res, 400, { error: 'Missing device id' });

            const { error } = await supabase
                .from('devices')
                .delete()
                .eq('id', id);

            if (error) throw error;
            return json(res, 200, { success: true });
        }

        if (req.method !== 'GET') {
            res.setHeader('Allow', 'GET,POST,PUT,DELETE');
            return json(res, 405, { error: 'Method not allowed' });
        }

        // Bộ hẹn giờ của Vercel (vercel.json > schedules) gọi, cho lúc mọi booth cùng im. Có CRON_SECRET thì phải khớp (Vercel tự gửi
        // kèm); chưa đặt thì vẫn chạy: việc này không xoá, không trả dữ liệu gì, và nhịp tim không đăng nhập của booth cũng kích đúng nó.
        if (String(req.query?.resource || '') === 'kiem-canh-bao') {
            const khoa = process.env.CRON_SECRET;
            if (khoa && req.headers.authorization !== `Bearer ${khoa}`) return json(res, 401, { error: 'Unauthorized' });
            await kiemCanhBao(supabase, { theoLich: true });
            return json(res, 200, { ok: true });
        }

        // Danh sách booth (kèm báo cáo tiền mặt, tên máy, thư mục cài) chỉ cho admin.
        if (!(await requireActiveAdmin(req, res, supabase))) return undefined;

        if (String(req.query?.resource || '') === 'canh-bao') return await xemCanhBao(res, supabase);

        if (String(req.query?.resource || '') === 'do-muot') {
            return json(res, 200, await tongHopDoMuot(supabase, req.query?.ngay));
        }

        const { data, error } = await supabase
            .from('devices')
            .select('*')
            .order('last_active', { ascending: false, nullsFirst: false });

        if (error) throw error;

        // Đính kèm báo cáo giấy + tiền mặt (nếu có) cho từng booth
        const { data: cfgRow } = await supabase
            .from('app_configs').select('config').eq('key', 'booth_reports').maybeSingle();
        const reports = (cfgRow?.config && typeof cfgRow.config === 'object' && !Array.isArray(cfgRow.config))
            ? { ...cfgRow.config } : {};
        // Báo cáo mỗi máy một dòng ('report:<device_id>', mới) đè lên JSON chung cũ.
        try {
            const { data: rRows } = await supabase.from('app_configs').select('key, config').like('key', 'report:%');
            (rRows || []).forEach((r) => { if (r.config && typeof r.config === 'object') reports[r.key.slice(7)] = r.config; });
        } catch (rErr) { console.warn('report read failed:', rErr?.message || rErr); }
        // Đính kèm các MÁY (hostname) đã từng gửi nhịp tim với device_id đó
        const { data: mRow } = await supabase
            .from('app_configs').select('config').eq('key', 'booth_machines').maybeSingle();
        const machinesAll = (mRow?.config && typeof mRow.config === 'object' && !Array.isArray(mRow.config))
            ? mRow.config : {};
        let features = {};
        try { features = await readFeatures(supabase); } catch (fErr) { console.warn('device_features read failed:', fErr?.message || fErr); }
        // Số giấy theo nhịp tim (dòng 'paper:<device_id>'), mới hơn số trong báo cáo lúc bật máy.
        const giay = {};
        try {
            const { data: pRows } = await supabase.from('app_configs').select('key, config').like('key', 'paper:%');
            (pRows || []).forEach((r) => { giay[r.key.slice(6)] = r.config; });
        } catch (pErr) { console.warn('paper read failed:', pErr?.message || pErr); }
        // Tình trạng máy in / máy ảnh booth gửi kèm nhịp tim (booth >= 0.0.48).
        const booth = {};
        try {
            const { data: bRows } = await supabase.from('app_configs').select('key, config').like('key', 'booth:%');
            (bRows || []).forEach((r) => { booth[r.key.slice(6)] = r.config; });
        } catch (bErr) { console.warn('booth status read failed:', bErr?.message || bErr); }
        const list = (Array.isArray(data) ? data : []).map((d) => ({
            ...d,
            id_photo: idPhotoOf(features, d.device_id),
            remote_dt: remoteOf(features, d.device_id),
            report: reports[d.device_id] || null,
            giay: giay[d.device_id] || null,
            booth: booth[d.device_id] || null,
            machines: machinesAll[d.device_id] || null,
        }));

        return json(res, 200, list);
    } catch (error) {
        console.error('Devices API failed:', error);
        return json(res, 500, { error: error.message || 'Devices API failed' });
    }
}
