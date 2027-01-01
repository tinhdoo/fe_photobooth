import fs from 'node:fs/promises';
import { formidable } from 'formidable';
import { getSupabaseAdmin, handleOptions, json } from '../lib/supabase.js';
import { requireActiveAdmin } from '../lib/auth.js';
import { suaCauHinhApp, suaDongCauHinh } from '../lib/cauHinh.js';
import { docHet } from '../lib/docHet.js';
import { gonHien, laNgay, locKhung } from '../lib/khungHien.js';

export const config = {
    api: {
        bodyParser: false,
    },
};

function parseForm(req) {
    const form = formidable({
        multiples: false,
        maxFileSize: 120 * 1024 * 1024,
        keepExtensions: true,
    });

    return new Promise((resolve, reject) => {
        form.parse(req, (error, fields, files) => {
            if (error) reject(error);
            else resolve({ fields, files });
        });
    });
}

function firstValue(value) {
    return Array.isArray(value) ? value[0] : value;
}

// Tên bucket không đổi trong đời một instance: hỏi một lần. Trước đây MỌI lượt tải khung đều liệt kê bucket rồi ghi lại quyền
// của nó trước khi làm việc chính -> khách chờ thêm 4 lượt hỏi ở màn Chọn khung.
let bucketDaBiet = null;

async function resolveBucket(supabase) {
    if (bucketDaBiet) return bucketDaBiet;
    bucketDaBiet = await timBucket(supabase);
    return bucketDaBiet;
}

async function timBucket(supabase) {
    const configuredBucket = process.env.SUPABASE_BUCKET || 'tomato';
    const { data, error } = await supabase.storage.listBuckets();
    if (error) throw error;

    const buckets = Array.isArray(data) ? data : [];
    if (buckets.some((item) => item.name === configuredBucket)) return configuredBucket;
    if (buckets.some((item) => item.name === 'photobooth')) return 'photobooth';
    if (buckets.length > 0) return buckets[0].name;
    return configuredBucket;
}

function cleanLayout(value) {
    return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
}

function cleanFilename(value) {
    const filename = String(value || 'frame.png').split(/[\\/]/).pop();
    return filename.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120) || `frame-${Date.now()}.png`;
}

function cleanFrameName(value) {
    if (!value) return '';
    const filename = String(value).split(/[\\/]/).pop();
    return filename.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120);
}

function cleanExtension(filename, mimetype) {
    const fromName = filename && filename.includes('.') ? filename.split('.').pop().toLowerCase() : '';
    if (fromName) return fromName.replace(/[^a-z0-9]/g, '') || 'bin';
    if (mimetype?.includes('png')) return 'png';
    if (mimetype?.includes('jpeg') || mimetype?.includes('jpg')) return 'jpg';
    if (mimetype?.includes('webp')) return 'webp';
    return 'bin';
}

function publicUrl(supabase, bucket, objectPath) {
    return supabase.storage.from(bucket).getPublicUrl(objectPath).data.publicUrl;
}

function withVersion(url, version) {
    const safeVersion = encodeURIComponent(String(version || Date.now()));
    return `${url}${url.includes('?') ? '&' : '?'}v=${safeVersion}`;
}

// Chỉ là dấu "khung vừa đổi": không được làm hỏng việc chính (file đã lưu xong). Tải 20-30 khung cùng lúc là gần trăm lần ghi
// vào cùng một dòng cấu hình -> ai đó đã ghi dấu SAU khi mình xong việc thì khỏi ghi nữa.
async function bumpFrameRevision(supabase, layout) {
    const xongLuc = Date.now();
    try {
        await suaCauHinhApp(supabase, (hienTai) => (Number(hienTai.frame_revision) >= xongLuc ? null : {
            ...hienTai,
            frame_revision: Date.now(),
            frame_revision_layout: layout || hienTai.frame_revision_layout || '',
            updated_at: new Date().toISOString(),
        }));
    } catch (error) {
        console.warn('frame_revision: chua ghi duoc (bo qua):', error?.message || error);
    }
}

function framePath(layout, name) {
    return `frames/${layout}/${name}`;
}

const DUOI_CAU_HINH = '.config.json';
function configPath(layout, name) {
    return `frames/${layout}/${name}${DUOI_CAU_HINH}`;
}

function iconPrefix(layout, name) {
    return `frames/${layout}/${name}.icon.`;
}

// Thumbnail (bản thu nhỏ ~400px) để grid tải nhẹ. Lưu cạnh frame: `<name>.thumb.<ext>`.
function thumbPrefix(layout, name) {
    return `frames/${layout}/${name}.thumb.`;
}

// Thứ tự hiển thị khung do admin kéo thả: dòng riêng app_configs key 'frame_order', config = { [layout]: [tên file] }.
// Dòng riêng (không nhét vào 'app') để trang Cài đặt lưu cấu hình không ghi đè mất thứ tự, và ngược lại.
const KHOA_THU_TU = 'frame_order';
// Ẩn / hiện, hẹn ngày từng khung: xem lib/khungHien.js.
const KHOA_HIEN = 'frame_hien';

async function docCaiDatKhung(supabase, batBuoc) {
    const { data, error } = await supabase
        .from('app_configs')
        .select('key, config')
        .in('key', [KHOA_THU_TU, KHOA_HIEN]);
    // Booth: đọc hỏng thì dùng thứ tự mặc định, khung nào cũng hiện. Trang quản lý: báo lỗi, vì admin bấm Lưu là thứ tự mặc định
    // đè mất thứ tự đã xếp.
    if (error && batBuoc && !/Could not find the table|does not exist/i.test(error.message || '')) throw error;
    const cua = (khoa) => {
        const config = (data || []).find((r) => r.key === khoa)?.config;
        return config && typeof config === 'object' ? config : {};
    };
    return { thuTu: cua(KHOA_THU_TU), hien: cua(KHOA_HIEN) };
}

async function saveOrder(req, res, supabase, layout) {
    if (!layout) return json(res, 400, { error: 'Missing layout' });
    const body = await readJsonBody(req);
    const names = [...new Set((Array.isArray(body?.names) ? body.names : []).map(cleanFrameName).filter(Boolean))].slice(0, 1000);

    // Đọc hỏng thì báo lỗi, không ghi (trước đây ghi đè là mất thứ tự của mọi bố cục khác).
    if (!(await suaDongCauHinh(supabase, KHOA_THU_TU, (cu) => ({ ...cu, [layout]: names })))) throw new Error('Thiếu bảng app_configs');
    await bumpFrameRevision(supabase, layout); // booth đang mở tải lại danh sách theo thứ tự mới
    return json(res, 200, { success: true });
}

// Ẩn / hiện / hẹn ngày cho một hoặc nhiều khung. Không có an, tu, den = luôn hiện (bỏ dòng cài đặt).
async function luuHien(req, res, supabase, layout) {
    if (!layout) return json(res, 400, { error: 'Missing layout' });
    const body = await readJsonBody(req);
    const names = [...new Set((Array.isArray(body?.names) ? body.names : []).map(cleanFrameName).filter(Boolean))].slice(0, 1000);
    if (!names.length) return json(res, 400, { error: 'Chưa chọn khung nào.' });
    const { tu, den } = body;
    if ((tu && !laNgay(tu)) || (den && !laNgay(den))) return json(res, 400, { error: 'Ngày không hợp lệ.' });
    if (tu && den && tu > den) return json(res, 400, { error: 'Ngày kết thúc phải sau ngày bắt đầu.' });

    const moi = gonHien(body);
    const daGhi = await suaDongCauHinh(supabase, KHOA_HIEN, (cu) => {
        const cua = { ...(cu[layout] || {}) };
        names.forEach((n) => { if (Object.keys(moi).length) cua[n] = moi; else delete cua[n]; });
        const { [layout]: _cu, ...khac } = cu;
        return Object.keys(cua).length ? { ...khac, [layout]: cua } : khac;
    });
    if (!daGhi) throw new Error('Thiếu bảng app_configs');
    await bumpFrameRevision(supabase, layout);
    return json(res, 200, { success: true });
}

// Xoá khung thì bỏ luôn cài đặt của nó, kẻo sau này tải lên khung cùng tên là bị ẩn sẵn. Hỏng thì thôi, khung đã xoá xong.
async function boHien(supabase, layout, name) {
    try {
        await suaDongCauHinh(supabase, KHOA_HIEN, (cu) => {
            if (!cu[layout]?.[name]) return null;
            const { [name]: _bo, ...cua } = cu[layout];
            return { ...cu, [layout]: cua };
        });
    } catch (error) {
        console.warn('frame_hien: chua bo duoc:', error?.message || error);
    }
}

// Khách chọn khung nào bao nhiêu lượt trong N ngày: mỗi lượt chụp đã lưu sẵn địa chỉ khung (meta_data.frame_url).
// Lượt in thêm không lưu khung nên không bị đếm hai lần.
async function demLuot(req, res, supabase) {
    const ngay = Math.min(365, Math.max(1, Number.parseInt(req.query.ngay, 10) || 30));
    const tu = new Date(Date.now() - ngay * 86400000).toISOString();
    const rows = await docHet((dau, cuoi) => supabase.from('photo_sessions')
        .select('id, khung:meta_data->>frame_url')
        .gte('created_at', tu)
        .order('created_at').order('id').range(dau, cuoi));
    const luot = {};
    for (const { khung } of rows) {
        const m = /\/frames\/([^/?#]+)\/([^/?#]+)/.exec(khung || '');
        if (!m) continue;
        let ten = m[2];
        try { ten = decodeURIComponent(ten); } catch { /* tên có dấu % trần: giữ nguyên */ }
        luot[`${m[1]}/${ten}`] = (luot[`${m[1]}/${ten}`] || 0) + 1;
    }
    return json(res, 200, { ngay, luot });
}

// Mỗi khung có tới 4 file (ảnh, ô, icon, ảnh nhỏ) -> đọc hết các trang: cắt ở 1000 file thì khung cũ mất file ô, bị coi là
// chưa có ô và biến khỏi booth.
async function lietKeHet(supabase, bucket, thuMuc) {
    const het = [];
    for (let offset = 0; offset < 20000; offset += 1000) {
        const { data, error } = await supabase.storage.from(bucket)
            .list(thuMuc, { limit: 1000, offset, sortBy: { column: 'created_at', order: 'desc' } });
        if (error) throw error;
        het.push(...(data || []));
        if ((data || []).length < 1000) break;
    }
    return het;
}

async function listFrames(req, res, supabase, bucket) {
    const layout = cleanLayout(req.query.layout);
    if (!layout) return json(res, 400, { error: 'Missing layout' });

    const [files, { thuTu, hien }] = await Promise.all([lietKeHet(supabase, bucket, `frames/${layout}`), docCaiDatKhung(supabase, Boolean(req.query.tat_ca))]);

    const coCauHinh = new Set(files.map((item) => item.name || '').filter((name) => name.endsWith(DUOI_CAU_HINH))
        .map((name) => name.slice(0, -DUOI_CAU_HINH.length)));
    const icons = new Map();
    const thumbs = new Map();
    files.forEach((item) => {
        const name = item.name || '';
        const iconIndex = name.indexOf('.icon.');
        if (iconIndex > 0) {
            icons.set(name.slice(0, iconIndex), name);
        }
        const thumbIndex = name.indexOf('.thumb.');
        if (thumbIndex > 0) {
            thumbs.set(name.slice(0, thumbIndex), name);
        }
    });

    const laAnhThe = layout.startsWith('id_photo');
    const tatCa = files
        .filter((item) => {
            const name = item.name || '';
            return item.id && !name.endsWith('.config.json') && !name.includes('.icon.') && !name.includes('.thumb.');
        })
        .map((item) => {
            const name = item.name;
            const objectPath = framePath(layout, name);
            const iconName = icons.get(name);
            const thumbName = thumbs.get(name);
            const frameVersion = item.updated_at || item.created_at || Date.now();
            const iconItem = iconName ? files.find((file) => file.name === iconName) : null;
            const iconVersion = iconItem?.updated_at || iconItem?.created_at || frameVersion;
            const thumbItem = thumbName ? files.find((file) => file.name === thumbName) : null;
            const thumbVersion = thumbItem?.updated_at || thumbItem?.created_at || frameVersion;
            const frameUrl = withVersion(publicUrl(supabase, bucket, objectPath), frameVersion);
            return {
                id: `${layout}-${name}`,
                name,
                layout,
                url: frameUrl,
                image: frameUrl,
                // File ô lưu theo tên ĐÃ LÀM SẠCH (cleanFrameName), file khung có thể còn tên gốc có dấu / ngoặc (đưa thẳng lên
                // storage): chỉ so tên gốc là khung đang dùng tốt bị coi như chưa có ô và biến khỏi booth.
                has_config: coCauHinh.has(name) || coCauHinh.has(cleanFrameName(name)),
                // Bản nhỏ cho grid; null nếu frame cũ chưa có -> frontend tự fallback về url gốc.
                thumb_url: thumbName ? withVersion(publicUrl(supabase, bucket, framePath(layout, thumbName)), thumbVersion) : null,
                icon_url: iconName ? withVersion(publicUrl(supabase, bucket, framePath(layout, iconName)), iconVersion) : null,
                created_at: item.created_at,
                updated_at: item.updated_at,
            };
        });

    // Booth không nhận khung CHƯA lưu vị trí ô ảnh: khung mới đứng đầu danh sách nên thành khung chọn sẵn, khách bấm In là
    // lỗi "Chưa tải được vị trí các ô ảnh". Khung ảnh thẻ có ô mặc định nên không lọc theo ô.
    // Khung đang ẩn / ngoài ngày hẹn cũng không đưa xuống booth. Admin (tat_ca=1) vẫn thấy hết, kèm dang_hien.
    const hienCua = (f) => gonHien(hien[layout]?.[cleanFrameName(f.name)]);
    const khachThay = new Set(locKhung(laAnhThe ? tatCa : tatCa.filter((f) => f.has_config), hienCua, { giuDotCuoi: !laAnhThe }));
    const frames = req.query.tat_ca
        ? tatCa.map((f) => ({ ...f, ...hienCua(f), dang_hien: khachThay.has(f) }))
        : tatCa.filter((f) => khachThay.has(f));

    // Theo thứ tự admin đã xếp. Khung chưa có trong danh sách (mới tải lên sau lần xếp) đứng ĐẦU,
    // mới nhất trước như cũ -> admin thấy ngay để kéo vào chỗ; khung đã xoá thì tên thừa tự bị bỏ qua.
    const viTri = new Map((Array.isArray(thuTu[layout]) ? thuTu[layout] : []).map((ten, i) => [ten, i]));
    if (viTri.size > 0) {
        // Tên lưu trong thứ tự đã qua cleanFrameName; khung chép thẳng vào kho có thể còn dấu / ngoặc trong tên.
        const cho = (f) => viTri.get(f.name) ?? viTri.get(cleanFrameName(f.name));
        const moi = frames.filter((f) => cho(f) === undefined);
        const daXep = frames.filter((f) => cho(f) !== undefined).sort((a, b) => cho(a) - cho(b));
        return json(res, 200, [...moi, ...daXep]);
    }
    return json(res, 200, frames);
}

async function uploadFrame(req, res, supabase, bucket) {
    const { fields, files } = await parseForm(req);
    const file = firstValue(files.file);
    const layout = cleanLayout(firstValue(fields.layout) || req.query.layout);

    if (!file) return json(res, 400, { error: 'Missing file' });
    if (!layout) return json(res, 400, { error: 'Missing layout' });

    const filename = cleanFilename(file.originalFilename);
    const objectPath = framePath(layout, filename);
    const buffer = await fs.readFile(file.filepath);

    const { data: exists } = await supabase.storage
        .from(bucket)
        .list(`frames/${layout}`, { search: filename, limit: 1 });

    if (Array.isArray(exists) && exists.some((item) => item.name === filename)) {
        return json(res, 409, { error: 'Frame already exists' });
    }

    const { error } = await supabase.storage
        .from(bucket)
        .upload(objectPath, buffer, {
            contentType: file.mimetype || 'image/png',
            upsert: false,
        });

    if (error) throw error;

    await bumpFrameRevision(supabase, layout);

    return json(res, 201, {
        id: `${layout}-${filename}`,
        name: filename,
        layout,
        url: withVersion(publicUrl(supabase, bucket, objectPath), Date.now()),
    });
}

async function getConfig(req, res, supabase, bucket, layout, name) {
    const { data, error } = await supabase.storage
        .from(bucket)
        .download(configPath(layout, name));

    if (error) {
        // Chỉ trả "chưa có ô" khi đúng là không có file. Lỗi tạm của storage mà cũng trả rỗng thì booth nhớ bản rỗng (khách
        // không in được khung đó), còn trang sửa khung hiện lưới mặc định -> bấm Lưu là mất ô đã căn.
        const ten = `${name}${DUOI_CAU_HINH}`;
        const { data: ds, error: dsLoi } = await supabase.storage.from(bucket).list(`frames/${layout}`, { search: ten, limit: 100 });
        if (dsLoi || (ds || []).some((item) => item.name === ten)) {
            return json(res, 502, { error: 'Chưa đọc được vị trí ô ảnh, vui lòng thử lại.' });
        }
        return json(res, 200, { borderRadius: 0, boxes: [] });
    }

    try {
        return json(res, 200, JSON.parse(await data.text()));
    } catch {
        return json(res, 200, { borderRadius: 0, boxes: [] });
    }
}

async function saveConfig(req, res, supabase, bucket, layout, name) {
    const body = await readJsonBody(req);
    if (!Array.isArray(body?.boxes) || !body.boxes.length) return json(res, 400, { error: 'Khung chưa có ô ảnh nào.' });
    const payload = Buffer.from(JSON.stringify(body || {}, null, 2), 'utf8');
    const { error } = await supabase.storage
        .from(bucket)
        .upload(configPath(layout, name), payload, {
            contentType: 'application/json',
            upsert: true,
        });

    if (error) throw error;
    await bumpFrameRevision(supabase, layout);
    return json(res, 200, { success: true });
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', (chunk) => {
            raw += chunk;
        });
        req.on('end', () => {
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch (error) {
                reject(error);
            }
        });
        req.on('error', reject);
    });
}

async function uploadIcon(req, res, supabase, bucket, layout, name) {
    const { files } = await parseForm(req);
    const file = firstValue(files.file);
    if (!file) return json(res, 400, { error: 'Missing file' });

    const extension = cleanExtension(file.originalFilename, file.mimetype);
    const objectPath = `${iconPrefix(layout, name)}${extension}`;
    const buffer = await fs.readFile(file.filepath);

    const { error } = await supabase.storage
        .from(bucket)
        .upload(objectPath, buffer, {
            contentType: file.mimetype || 'image/png',
            upsert: true,
        });

    if (error) throw error;
    await bumpFrameRevision(supabase, layout);
    return json(res, 200, { success: true, icon_url: withVersion(publicUrl(supabase, bucket, objectPath), Date.now()) });
}

// Lưu thumbnail (bản thu nhỏ) do client tạo sẵn. Dùng cho cả upload mới lẫn tạo bù frame cũ.
async function uploadThumb(req, res, supabase, bucket, layout, name) {
    if (!layout || !name) return json(res, 400, { error: 'Missing layout or name' });
    const { files } = await parseForm(req);
    const file = firstValue(files.file);
    if (!file) return json(res, 400, { error: 'Missing file' });

    const extension = cleanExtension(file.originalFilename, file.mimetype);
    const objectPath = `${thumbPrefix(layout, name)}${extension}`;
    const buffer = await fs.readFile(file.filepath);

    const { error } = await supabase.storage
        .from(bucket)
        .upload(objectPath, buffer, {
            contentType: file.mimetype || 'image/png',
            upsert: true,
        });

    if (error) throw error;
    await bumpFrameRevision(supabase, layout);
    return json(res, 200, { success: true, thumb_url: withVersion(publicUrl(supabase, bucket, objectPath), Date.now()) });
}

// Ghi ĐÈ ảnh khung bằng bản overlay đã "đục lỗ" (chế độ dò theo màu ở editor tạo ra:
// các pixel trùng màu đánh dấu -> alpha 0). Dùng upsert để thay đúng file khung sẵn có,
// nhờ vậy toàn bộ luồng chạy sau (Edit/Capture/In) hoạt động y hệt khung PNG khoét lỗ.
async function uploadOverlay(req, res, supabase, bucket, layout, name) {
    if (!layout || !name) return json(res, 400, { error: 'Missing layout or name' });
    const { files } = await parseForm(req);
    const file = firstValue(files.file);
    if (!file) return json(res, 400, { error: 'Missing file' });

    const objectPath = framePath(layout, name);
    const buffer = await fs.readFile(file.filepath);

    const { error } = await supabase.storage
        .from(bucket)
        .upload(objectPath, buffer, {
            contentType: file.mimetype || 'image/png',
            upsert: true,
        });

    if (error) throw error;
    await bumpFrameRevision(supabase, layout);
    return json(res, 200, { success: true, url: withVersion(publicUrl(supabase, bucket, objectPath), Date.now()) });
}

async function deleteFrame(req, res, supabase, bucket, layout, name) {
    const files = (await lietKeHet(supabase, bucket, `frames/${layout}`)).map((item) => item.name || '');
    // Khung đưa thẳng lên storage còn tên gốc (có dấu, ngoặc...); ô ảnh, icon, ảnh nhỏ của nó lưu theo tên đã làm sạch. Xoá đúng
    // tên gốc: trước đây chỉ xoá tên đã làm sạch nên báo "đã xoá" mà khung vẫn còn.
    const goc = String(req.query.name || '').split(/[\\/]/).pop();
    const ten = files.includes(goc) ? goc : name;
    const paths = [framePath(layout, ten)];
    // Có khung khác mang đúng tên đã làm sạch -> file đi kèm là của khung đó, giữ lại.
    if (ten === name || !files.includes(name)) {
        paths.push(configPath(layout, name));
        files.filter((f) => f.startsWith(`${name}.icon.`) || f.startsWith(`${name}.thumb.`)).forEach((f) => paths.push(framePath(layout, f)));
    }

    const { error } = await supabase.storage.from(bucket).remove(paths);
    if (error) throw error;
    if (ten === name || !files.includes(name)) await boHien(supabase, layout, name);

    await bumpFrameRevision(supabase, layout);

    return json(res, 200, { success: true });
}

// ─── Icon/Sticker cho khách (gộp chung function để không vượt 12 serverless của Vercel Hobby) ───
// Lưu ở thư mục `face-icons/`. Truy cập qua /api/frames?kind=sticker.
const ICON_FOLDER = 'face-icons';

async function listStickerIcons(res, supabase, bucket) {
    const { data, error } = await supabase.storage
        .from(bucket)
        .list(ICON_FOLDER, { limit: 1000, sortBy: { column: 'created_at', order: 'desc' } });
    if (error) throw error;
    const icons = (Array.isArray(data) ? data : [])
        .filter((it) => it.id && it.name && !it.name.startsWith('.'))
        .map((it) => ({
            id: it.name,
            name: it.name,
            url: withVersion(publicUrl(supabase, bucket, `${ICON_FOLDER}/${it.name}`), it.updated_at || it.created_at),
        }));
    return json(res, 200, icons);
}

async function uploadStickerIcon(req, res, supabase, bucket) {
    const { files } = await parseForm(req);
    const file = firstValue(files.file);
    if (!file) return json(res, 400, { error: 'Missing file' });
    const name = cleanFilename(file.originalFilename);
    const buffer = await fs.readFile(file.filepath);
    const { error } = await supabase.storage
        .from(bucket)
        .upload(`${ICON_FOLDER}/${name}`, buffer, { contentType: file.mimetype || 'image/png', upsert: true });
    if (error) throw error;
    return json(res, 201, { id: name, name, url: withVersion(publicUrl(supabase, bucket, `${ICON_FOLDER}/${name}`), Date.now()) });
}

async function renameStickerIcon(req, res, supabase, bucket) {
    const body = await readJsonBody(req);
    const from = cleanFrameName(body.name);
    let to = cleanFrameName(body.newName);
    if (!from || !to) return json(res, 400, { error: 'Missing name/newName' });
    if (!to.includes('.') && from.includes('.')) to = `${to}.${from.split('.').pop()}`;
    const { error } = await supabase.storage.from(bucket).move(`${ICON_FOLDER}/${from}`, `${ICON_FOLDER}/${to}`);
    if (error) throw error;
    return json(res, 200, { id: to, name: to, url: withVersion(publicUrl(supabase, bucket, `${ICON_FOLDER}/${to}`), Date.now()) });
}

async function deleteStickerIcon(req, res, supabase, bucket) {
    const name = cleanFrameName(req.query.name);
    if (!name) return json(res, 400, { error: 'Missing name' });
    const { error } = await supabase.storage.from(bucket).remove([`${ICON_FOLDER}/${name}`]);
    if (error) throw error;
    return json(res, 200, { success: true });
}

async function handleStickerIcons(req, res, supabase, bucket) {
    if (req.method === 'GET') return listStickerIcons(res, supabase, bucket);
    if (req.method === 'POST') {
        const ct = String(req.headers['content-type'] || '');
        if (ct.includes('multipart/form-data')) return uploadStickerIcon(req, res, supabase, bucket);
        return renameStickerIcon(req, res, supabase, bucket);
    }
    if (req.method === 'DELETE') return deleteStickerIcon(req, res, supabase, bucket);
    res.setHeader('Allow', 'GET,POST,DELETE,OPTIONS');
    return json(res, 405, { error: 'Method not allowed' });
}

export default async function handler(req, res) {
    if (handleOptions(req, res)) return;

    try {
        const supabase = getSupabaseAdmin();
        const bucket = await resolveBucket(supabase);
        // Thêm / sửa / xoá khung, sticker: CHỈ admin đã đăng nhập (trang Frame trên web; booth chỉ đọc). Trước 2026-12-18 chỉ
        // việc xếp thứ tự mới kiểm, ai biết địa chỉ cũng xoá được hết khung của mọi booth.
        if (req.method !== 'GET' && !(await requireActiveAdmin(req, res, supabase))) return undefined;
        if (req.method !== 'GET') await supabase.storage.updateBucket(bucket, { public: true }).catch(() => null);

        // Nhánh quản lý icon/sticker cho khách.
        if (String(req.query.kind || '') === 'sticker') {
            return await handleStickerIcons(req, res, supabase, bucket);
        }

        const layout = cleanLayout(req.query.layout);
        const name = cleanFrameName(req.query.name || '');
        const resource = String(req.query.resource || '').trim();

        if (req.method === 'GET') {
            if (resource === 'config') return await getConfig(req, res, supabase, bucket, layout, name);
            if (resource === 'luot') return (await requireActiveAdmin(req, res, supabase)) ? await demLuot(req, res, supabase) : undefined;
            return await listFrames(req, res, supabase, bucket);
        }

        if (req.method === 'POST') {
            if (resource === 'order') return await saveOrder(req, res, supabase, layout);
            if (resource === 'hien') return await luuHien(req, res, supabase, layout);
            if (resource === 'config') return await saveConfig(req, res, supabase, bucket, layout, name);
            if (resource === 'icon') return await uploadIcon(req, res, supabase, bucket, layout, name);
            if (resource === 'thumb') return await uploadThumb(req, res, supabase, bucket, layout, name);
            if (resource === 'overlay') return await uploadOverlay(req, res, supabase, bucket, layout, name);
            return await uploadFrame(req, res, supabase, bucket);
        }

        if (req.method === 'DELETE') {
            if (!layout || !name) return json(res, 400, { error: 'Missing layout or name' });
            return await deleteFrame(req, res, supabase, bucket, layout, name);
        }

        res.setHeader('Allow', 'GET,POST,DELETE,OPTIONS');
        return json(res, 405, { error: 'Method not allowed' });
    } catch (error) {
        console.error('Frames API failed:', error);
        return json(res, 500, { error: error.message || 'Frames API failed' });
    }
}
