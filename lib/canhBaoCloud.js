// Cảnh báo sự cố booth: đọc dữ liệu, gửi Telegram, phần cài đặt cho trang quản lý. Quyết định có báo hay không: lib/canhBao.js.
//
// Ai kích việc kiểm: nhịp tim của bất kỳ booth nào đang sống (mỗi phút), và bộ hẹn giờ của Vercel (vercel.json > schedules, 15 phút
// một lần) gọi GET /api/devices?resource=kiem-canh-bao cho lúc MỌI booth cùng im: cả quán mất mạng, mất điện.
//
// app_configs: 'canh_bao' = cài đặt + người nhận; 'canh_bao_tt' = trạng thái đang theo dõi, tin chờ gửi, 20 tin gần nhất.
// Token bot CHỈ nằm ở biến môi trường TELEGRAM_BOT_TOKEN trên Vercel, không lưu database, không trả về trình duyệt.
import { randomInt } from 'node:crypto';
import { json } from './supabase.js';
import { suaDongCauHinh } from './cauHinh.js';
import { docCaiDat, tinhCanhBao, duocTheoDoi, canLuotCuoi, cuaMay } from './canhBao.js';

const KHOA = 'canh_bao';
const KHOA_TT = 'canh_bao_tt';
const NHIP_KIEM_MS = 50 * 1000;
const DANG_GUI_MS = 60 * 1000;
const HAN_TIN_MS = 3 * 3600 * 1000;       // tin chưa gửi được mà cũ quá thì bỏ
const HAN_MA_MS = 15 * 60 * 1000;
const DAI_TIN = 3900;                     // Telegram từ chối tin quá 4096 ký tự
const TOI_DA_NGUOI = 5;
const NGAY_MAY_CU = 14;

// Tên máy, lý do lỗi tới từ nhịp tim (không đăng nhập): bỏ dấu chấm, hai chấm, gạch chéo... để không thành đường link trong tin báo.
const lamSach = (chu, dai) => String(chu).replace(/https?/gi, ' ').replace(/[^\p{L}\p{N} ,()-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, dai);

const tokenBot = () => String(globalThis.process?.env?.TELEGRAM_BOT_TOKEN || '').trim();

async function goiTelegram(lenh, than = {}) {
    let res;
    try {
        res = await fetch(`https://api.telegram.org/bot${tokenBot()}/${lenh}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(than),
            signal: AbortSignal.timeout(6000),
        });
    } catch {
        throw new Error('Không gọi được Telegram'); // lỗi gốc có thể kèm địa chỉ chứa token -> không chuyển tiếp
    }
    const kq = await res.json().catch(() => null);
    if (!res.ok || !kq?.ok) throw new Error(`Telegram: ${String(kq?.description || res.status).slice(0, 120)}`);
    return kq.result;
}

// Gửi cho mọi người nhận. Trả { ok: có ít nhất một người nhận được, loi }.
async function guiHet(chats, chu) {
    const kq = await Promise.allSettled(chats.map((c) => goiTelegram('sendMessage', { chat_id: c.id, text: chu, disable_web_page_preview: true })));
    const hong = kq.map((k, i) => (k.status === 'rejected' ? `${chats[i].ten}: ${k.reason?.message}` : '')).filter(Boolean);
    return { ok: kq.some((k) => k.status === 'fulfilled'), loi: hong.join(' · ') };
}

async function docDong(supabase, khoa) {
    const { data, error } = await supabase.from('app_configs').select('key, config').in('key', khoa);
    if (error) throw error;
    return Object.fromEntries((data || []).map((r) => [r.key, r.config]));
}

// Máy còn hoạt động trong 14 ngày, kèm số giấy và tình trạng gửi cùng nhịp tim.
async function docMay(supabase, bayGio) {
    const [ds, giay, booth] = await Promise.all([
        supabase.from('devices').select('device_id, name, last_active').gte('last_active', new Date(bayGio - NGAY_MAY_CU * 86400000).toISOString()),
        supabase.from('app_configs').select('key, config').like('key', 'paper:%'),
        supabase.from('app_configs').select('key, config').like('key', 'booth:%'),
    ]);
    const loi = ds.error || giay.error || booth.error;
    if (loi) throw loi;
    const theo = (rows, dau) => new Map((rows || []).map((r) => [r.key.slice(dau.length), r.config]));
    const soGiay = theo(giay.data, 'paper:');
    const tinhTrang = theo(booth.data, 'booth:');
    return (ds.data || []).map((d) => {
        const b = tinhTrang.get(d.device_id);
        return {
            id: d.device_id,
            ten: lamSach(d.name || '', 40) || `Máy ${lamSach(d.device_id, 120).slice(-6).toUpperCase()}`,
            luc: new Date(d.last_active).getTime(),
            giay: soGiay.get(d.device_id) || null,
            booth: b ? { ...b, luc: new Date(b.luc).getTime() } : null,
        };
    }).sort((a, b) => a.ten.localeCompare(b.ten, 'vi'));
}

/** Một lần kiểm + gửi tin. Gọi bao nhiêu lần cũng được: trong 50 giây chỉ một lần có tác dụng, mỗi sự cố chỉ một tin. */
export async function kiemCanhBao(supabase, { bayGio = Date.now(), theoLich = false } = {}) {
    if (!tokenBot()) return;
    const dong = await docDong(supabase, [KHOA, KHOA_TT]);
    const caiDat = docCaiDat(dong[KHOA]);
    const tt = dong[KHOA_TT] || {};
    if (!caiDat.chats.length || bayGio - (tt.kiem_luc || 0) < NHIP_KIEM_MS) return;

    const may = (await docMay(supabase, bayGio)).filter((m) => duocTheoDoi(caiDat, m));
    await Promise.all(may.filter((m) => canLuotCuoi(m, cuaMay(tt.may, m.id), bayGio)).map(async (m) => {
        const { data, error } = await supabase.from('photo_sessions').select('created_at')
            .eq('meta_data->>device_id', m.id).order('created_at', { ascending: false }).limit(1);
        if (error) throw error; // không biết thì thôi kiểm lần này, không đoán
        m.luotCuoi = data?.[0] ? new Date(data[0].created_at).getTime() : 0;
    }));

    // Ghi trạng thái CÓ ĐIỀU KIỆN rồi mới gửi: hai nhịp tim cùng lúc thì chỉ bên ghi được mới gửi.
    let gui = [];
    await suaDongCauHinh(supabase, KHOA_TT, (hienTai) => {
        gui = [];
        if (bayGio - (hienTai.kiem_luc || 0) < NHIP_KIEM_MS) return null;
        const kq = tinhCanhBao({ bayGio, caiDat, tt: hienTai, may, theoLich });
        const moi = kq.tin.map((chu) => ({ luc: bayGio, chu }));
        const cho = [...(hienTai.cho_gui || []), ...moi].filter((x) => bayGio - x.luc < HAN_TIN_MS).slice(-30);
        // Gửi vừa đủ một tin, phần dư chờ lần kiểm sau.
        let dai = 0;
        if (!(bayGio - (hienTai.dang_gui || 0) < DANG_GUI_MS)) gui = cho.filter((x) => (dai += x.chu.length + 1) <= DAI_TIN);
        return {
            ...kq.tt,
            cho_gui: cho,
            gan_day: [...moi.reverse(), ...(hienTai.gan_day || [])].slice(0, 20),
            dang_gui: gui.length ? bayGio : (hienTai.dang_gui || null),
        };
    });
    if (!gui.length) return;

    const { ok, loi } = await guiHet(caiDat.chats, gui.map((x) => x.chu).join('\n'));
    if (loi) console.warn('[canh-bao]', loi);
    await suaDongCauHinh(supabase, KHOA_TT, (hienTai) => ({
        ...hienTai,
        dang_gui: null,
        loi_gui: loi || null,
        cho_gui: ok ? (hienTai.cho_gui || []).filter((x) => !gui.some((g) => g.luc === x.luc && g.chu === x.chu)) : (hienTai.cho_gui || []),
    }));
}

/** Cất tình trạng máy booth gửi kèm nhịp tim (booth >= 0.0.48): { nghi, may_in, may_anh }. Nhịp tim không đăng nhập -> chỉ nhận đúng kiểu. */
export async function catTinhTrangBooth(supabase, deviceId, than, now) {
    if (typeof than?.nghi !== 'boolean') return;
    const chu = (k) => (typeof than[k] === 'string' ? { [k]: lamSach(than[k], 80) } : {});
    const { error } = await supabase.from('app_configs').upsert(
        { key: `booth:${deviceId.slice(0, 120)}`, config: { nghi: than.nghi, ...chu('may_in'), ...chu('may_anh'), luc: now }, updated_at: now },
        { onConflict: 'key' },
    );
    if (error) console.warn('booth status update failed:', error.message);
}

// ---------------------------------------------------------------- trang quản lý (nơi gọi đã kiểm quyền admin)
export async function xemCanhBao(res, supabase) {
    const [dong, may] = await Promise.all([docDong(supabase, [KHOA, KHOA_TT]), docMay(supabase, Date.now())]);
    const caiDat = docCaiDat(dong[KHOA]);
    return json(res, 200, {
        co_bot: Boolean(tokenBot()),
        cai_dat: { gio_mo: caiDat.gio_mo, gio_dong: caiDat.gio_dong, giay: caiDat.giay },
        chats: caiDat.chats.map((c) => ({ id: c.id, ten: c.ten })),
        may: may.map((m) => ({ id: m.id, ten: m.ten, theo_doi: duocTheoDoi(caiDat, m) })),
        gan_day: dong[KHOA_TT]?.gan_day || [],
        loi_gui: dong[KHOA_TT]?.loi_gui || null,
    });
}

const suaCaiDat = (supabase, sua) => suaDongCauHinh(supabase, KHOA, sua);
const traChats = (res, config) => json(res, 200, { chats: docCaiDat(config).chats.map((c) => ({ id: c.id, ten: c.ten })) });

export async function suaCanhBao(req, res, supabase) {
    const than = req.body || {};
    const viec = String(than.viec || '');

    if (viec === 'luu') {
        const moi = {};
        for (const k of ['gio_mo', 'gio_dong', 'giay', 'theo_doi']) if (than[k] !== undefined) moi[k] = than[k];
        const sach = docCaiDat(moi);
        const sai = ['gio_mo', 'gio_dong', 'giay'].some((k) => moi[k] !== undefined && sach[k] !== moi[k])
            || (moi.theo_doi !== undefined && (sach.theo_doi !== moi.theo_doi || Object.values(moi.theo_doi).some((v) => typeof v !== 'boolean')));
        if (sai) return json(res, 400, { error: 'Giá trị không hợp lệ.' });
        await suaCaiDat(supabase, (cu) => ({ ...cu, ...moi, ...(moi.theo_doi ? { theo_doi: { ...(cu.theo_doi || {}), ...moi.theo_doi } } : {}) }));
        return json(res, 200, { success: true });
    }

    if (viec === 'bo') {
        return traChats(res, await suaCaiDat(supabase, (cu) => ({ ...cu, chats: docCaiDat(cu).chats.filter((c) => String(c.id) !== String(than.id)) })));
    }

    if (!['noi', 'nhan', 'thu'].includes(viec)) return json(res, 400, { error: 'Việc không hợp lệ.' });
    if (!tokenBot()) return json(res, 400, { error: 'Chưa có TELEGRAM_BOT_TOKEN trên Vercel.' });

    try {
        if (viec === 'noi') {
            const { username } = await goiTelegram('getMe');
            const ma = String(randomInt(100000, 1000000));
            await suaCaiDat(supabase, (cu) => ({ ...cu, noi: { ma, han: Date.now() + HAN_MA_MS } }));
            return json(res, 200, { ma, bot: username, link: `https://t.me/${username}?start=${ma}` });
        }

        const caiDat = docCaiDat((await docDong(supabase, [KHOA]))[KHOA]);
        if (viec === 'nhan') {
            const noi = caiDat.noi;
            if (!noi?.ma || !(noi.han > Date.now())) return json(res, 400, { error: 'Mã đã hết hạn, bấm Nối lại.' });
            const capNhat = await goiTelegram('getUpdates', { offset: -100, limit: 100, allowed_updates: ['message'] });
            const dung = new RegExp(`^/start(@\\w+)? ${noi.ma}$`);
            const chat = [...(capNhat || [])].reverse().find((u) => dung.test(String(u.message?.text || '').trim()))?.message.chat;
            if (!chat) return json(res, 200, { cho: true });
            const ten = String(chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || 'Telegram').slice(0, 60);
            const config = await suaCaiDat(supabase, (cu) => ({
                ...cu,
                noi: null,
                chats: [...docCaiDat(cu).chats.filter((c) => String(c.id) !== String(chat.id)), { id: chat.id, ten }].slice(-TOI_DA_NGUOI),
            }));
            await guiHet([{ id: chat.id, ten }], '✅ Đã nối. Booth có sự cố sẽ báo ở đây.');
            return traChats(res, config);
        }

        if (!caiDat.chats.length) return json(res, 400, { error: 'Chưa có người nhận.' });
        const { loi } = await guiHet(caiDat.chats, '✅ Tin thử từ trang quản lý booth.');
        return loi ? json(res, 502, { error: loi }) : json(res, 200, { success: true });
    } catch (error) {
        return json(res, 502, { error: error?.message || 'Telegram không trả lời.' });
    }
}
