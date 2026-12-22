// Dòng cấu hình chung app_configs key 'app' (giá, lịch giá, hình nền, booth ẩn...). Nhiều nơi cùng sửa một dòng JSON:
// trang Cài đặt, tải khung, đổi hình nền, ẩn booth. Trước 2026-12-18 mỗi nơi đọc -> sửa -> ghi đè cả dòng: hai việc cùng
// lúc thì việc ghi sau làm mất thay đổi của việc kia (lưu giá đúng lúc đang tải hàng loạt khung là mất giá vừa lưu).
// Giờ ghi có điều kiện theo updated_at: ai đó vừa ghi thì đọc lại rồi áp thay đổi lên bản mới nhất.
// Không bắt chữ "schema cache": lúc mất kết nối DB, PostgREST cũng trả "Could not query the database for the schema cache".
const thieuBang = (error) => /Could not find the table|does not exist/i.test(error?.message || '');
const SO_LAN = 8;
const ngu = (ms) => new Promise((ok) => setTimeout(ok, ms));

/**
 * Sửa MỘT dòng app_configs (key). `sua(hienTai)` trả bản mới (gọi lại nếu có người vừa ghi), hoặc null khi không còn gì phải ghi.
 * `docDuPhong` dùng khi dòng chưa có.
 * Trả bản vừa ghi, hoặc null khi chưa có bảng app_configs.
 */
export async function suaDongCauHinh(supabase, key, sua, docDuPhong = async () => ({})) {
    for (let lan = 0; lan < SO_LAN; lan += 1) {
        const { data: row, error } = await supabase
            .from('app_configs').select('config, updated_at').eq('key', key).maybeSingle();
        if (error && thieuBang(error)) return null;
        if (error) throw error;

        const coSan = row?.config && typeof row.config === 'object' && !Array.isArray(row.config)
            && Object.keys(row.config).length > 0;
        const moi = sua(coSan ? row.config : await docDuPhong());
        if (!moi) return row?.config ?? null;
        const updated_at = new Date().toISOString();

        if (!row) {
            const { error: themLoi } = await supabase.from('app_configs').insert({ key, config: moi, updated_at });
            if (!themLoi) return moi;
            if (themLoi.code !== '23505') throw themLoi; // 23505: nơi khác vừa tạo dòng -> đọc lại
        } else {
            const { data: daGhi, error: ghiLoi } = await supabase
                .from('app_configs').update({ config: moi, updated_at })
                .eq('key', key).eq('updated_at', row.updated_at)
                .select('key').maybeSingle();
            if (ghiLoi) throw ghiLoi;
            if (daGhi) return moi;
        }
        await ngu(20 + Math.floor(Math.random() * 60 * (lan + 1)));
    }
    throw new Error('Cấu hình đang được sửa ở nơi khác, vui lòng thử lại.');
}

/** Dòng cấu hình chung 'app'. */
export const suaCauHinhApp = (supabase, sua, docDuPhong) => suaDongCauHinh(supabase, 'app', sua, docDuPhong);
