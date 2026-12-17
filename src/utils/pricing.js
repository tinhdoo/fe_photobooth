// Tính giá hiệu lực từ cấu hình + lịch giá (price_schedule). Booth gọi lúc khách chọn gói / in thêm, trang
// Cài đặt gọi để vẽ bảng xem trước -> hai bên dùng CHUNG một hàm nên bảng xem trước luôn khớp booth.
//
// price_schedule có 2 loại mục:
//  1. Khung giờ (kieu === 'khung', từ booth 0.0.38):
//       { id, kieu: 'khung', days: [1..5], tu: '14:00', den: '17:00', price, print_price, enabled }
//     days theo Date.getDay() (0 = CN, 1 = T2 ... 6 = T7). den '24:00' = hết ngày; den <= tu = qua đêm
//     (T6 22:00–02:00 phủ tới 2 giờ sáng T7). Ô giá để trống = giữ giá ngoài khung.
//     Booth cũ không biết loại này: mục không có run_at nên bị bỏ qua (giá ngoài khung).
//  2. Mốc kiểu cũ (trước 0.0.38), giữ để lịch đã đặt vẫn chạy đúng:
//     - repeat === 'daily': mỗi ngày tới ĐÚNG GIỜ của run_at -> đổi sang giá này, giữ tới mốc kế (qua nửa đêm).
//     - còn lại (once)    : chạy MỘT lần khi đã qua run_at.
//     Giá = giá của MỐC ĐÃ KÍCH HOẠT GẦN NHẤT (<= bây giờ).
//
// Thứ tự ưu tiên: khung giờ đang chạy > mốc kiểu cũ > giá gốc.

const PHUT_NGAY = 24 * 60;
const PHUT_TUAN = 7 * PHUT_NGAY;
const DAY_MS = 24 * 60 * 60 * 1000;

export const docLichGia = (raw) => {
    try {
        const lich = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return Array.isArray(lich) ? lich.filter((it) => it && typeof it === 'object') : [];
    } catch {
        return [];
    }
};

// 'HH:MM' -> số phút trong ngày (0..1440, '24:00' = 1440). Sai dạng -> null.
export const docPhut = (s) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim());
    if (!m || Number(m[2]) > 59) return null;
    const v = Number(m[1]) * 60 + Number(m[2]);
    return v <= PHUT_NGAY ? v : null;
};

export const ngayKhung = (k) => (Array.isArray(k?.days)
    ? [...new Set(k.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
    : []);

// Số phút khung kéo dài (den <= tu: qua đêm). 0 = khung hỏng.
export const doDaiKhung = (k) => {
    const tu = docPhut(k?.tu);
    const den = docPhut(k?.den);
    if (tu == null || den == null || tu >= PHUT_NGAY) return 0;
    return den > tu ? den - tu : den + PHUT_NGAY - tu;
};

const vongTuan = (x) => ((x % PHUT_TUAN) + PHUT_TUAN) % PHUT_TUAN;

// Hai khung có giờ chồng nhau ở ngày nào đó không (trang Cài đặt chặn khung trùng).
export const khungTrung = (a, b) => {
    const da = doDaiKhung(a);
    const db = doDaiKhung(b);
    if (!da || !db) return false;
    const ta = docPhut(a.tu);
    const tb = docPhut(b.tu);
    return ngayKhung(a).some((x) => ngayKhung(b).some((y) => {
        const sa = x * PHUT_NGAY + ta;
        const sb = y * PHUT_NGAY + tb;
        return vongTuan(sb - sa) < da || vongTuan(sa - sb) < db;
    }));
};

const dailyTimeOf = (item) => {
    // Lấy giờ:phút trong ngày từ run_at (datetime-local) hoặc item.time ("HH:MM").
    if (item?.time && /^\d{1,2}:\d{2}/.test(item.time)) {
        const [h, m] = item.time.split(':').map(Number);
        return { h: h || 0, m: m || 0 };
    }
    if (item?.run_at) {
        const d = new Date(item.run_at);
        if (!isNaN(d)) return { h: d.getHours(), m: d.getMinutes() };
    }
    return null;
};

// Giá theo mốc kiểu cũ (daily / once). Không có mốc nào đã chạy -> null.
const giaMocCu = (lich, configs, now) => {
    let best = null; // { firedAt: Date, item }
    // Mốc admin đổi GIÁ GỐC (cloud tự đóng khi lưu giá gói / giá in thêm). Mốc 'một lần' đã chạy TRƯỚC
    // đó coi như đã dùng xong, nhường cho giá gốc mới. Không có mốc này, một mốc 'một lần' đã qua đè
    // giá gốc mãi mãi (sửa giá trong Cài đặt không ăn). Mốc hằng ngày KHÔNG bị cắt: giá theo giờ trong
    // ngày vẫn chạy, đổi giá gốc giữa ngày không xoá giờ vàng đang chạy.
    const giaGocLuc = configs?.price_updated_at ? new Date(configs.price_updated_at).getTime() : NaN;

    for (const item of lich) {
        if (item.kieu === 'khung' || item.enabled === false) continue;

        let firedAt = null;
        if (item.repeat === 'daily') {
            const t = dailyTimeOf(item);
            if (!t) continue;
            const todayAt = new Date(now);
            todayAt.setHours(t.h, t.m, 0, 0);
            // Mốc gần nhất đã qua: hôm nay@T nếu đã tới, ngược lại hôm qua@T (giữ giá qua nửa đêm).
            firedAt = todayAt <= now ? todayAt : new Date(todayAt.getTime() - DAY_MS);
        } else if (item.run_at) {
            const d = new Date(item.run_at);
            if (isNaN(d) || d > now) continue; // một lần: chỉ tính khi đã qua
            // Thêm mốc với giờ ĐÃ QUA (= áp từ lúc thêm): mốc chạy từ lúc được thêm, không phải từ run_at.
            // id = Date.now() lúc thêm (Cài đặt). Không tính lúc thêm thì mốc thêm SAU lần đổi giá gốc
            // nhưng chọn giờ trước đó bị coi là cũ và bị bỏ.
            const themLuc = Number(item.id);
            firedAt = (themLuc > 1.5e12 && themLuc <= now.getTime() && themLuc > d.getTime()) ? new Date(themLuc) : d;
            if (firedAt.getTime() < giaGocLuc) continue;
        }

        if (!firedAt) continue;
        if (!best || firedAt > best.firedAt) best = { firedAt, item };
    }
    return best ? best.item : null;
};

// Khung giờ đang chạy lúc `now` + lúc khung kết thúc. Trang Cài đặt không cho khung trùng; nếu vẫn trùng, khung
// thêm sau thắng. Trả { khung, het: Date } hoặc null.
export const khungDangChay = (configs, now = new Date()) => {
    let tot = null;
    const w = now.getDay() * PHUT_NGAY + now.getHours() * 60 + now.getMinutes();
    for (const k of docLichGia(configs?.price_schedule)) {
        if (k.kieu !== 'khung' || k.enabled === false) continue;
        const dai = doDaiKhung(k);
        if (!dai) continue;
        const tu = docPhut(k.tu);
        for (const d of ngayKhung(k)) {
            const vao = vongTuan(w - (d * PHUT_NGAY + tu)); // số phút đã vào khung
            if (vao >= dai || (tot && Number(k.id) <= Number(tot.khung.id))) continue;
            const het = new Date(now);
            het.setSeconds(0, 0);
            het.setMinutes(het.getMinutes() + (dai - vao));
            tot = { khung: k, het };
        }
    }
    return tot;
};

// Giá khi KHÔNG tính khung giờ: mốc kiểu cũ nếu có, không thì giá gốc.
const giaNgoaiKhung = (configs, now) => {
    const base = {
        price: parseInt(configs?.price) || 60000,
        print_price: parseInt(configs?.print_price) || 20000,
        mobile_price: parseInt(configs?.mobile_price) || 30000,
        mobile_print_price: parseInt(configs?.mobile_print_price) || 10000,
    };

    const lich = docLichGia(configs?.price_schedule);
    const it = lich.length ? giaMocCu(lich, configs, now) : null;
    return it ? {
        price: parseInt(it.price) || base.price,
        print_price: parseInt(it.print_price) || base.print_price,
        mobile_price: parseInt(it.mobile_price) || base.mobile_price,
        mobile_print_price: parseInt(it.mobile_print_price) || base.mobile_print_price,
    } : base;
};

export const getCurrentPricing = (configs, now = new Date()) => {
    let gia = null;
    try {
        gia = giaNgoaiKhung(configs, now);
        const dang = khungDangChay(configs, now);
        if (dang) {
            gia = {
                ...gia,
                price: parseInt(dang.khung.price) || gia.price,
                print_price: parseInt(dang.khung.print_price) || gia.print_price,
            };
        }
    } catch (e) {
        console.error('Error parsing price schedule:', e);
    }
    return gia || {
        price: parseInt(configs?.price) || 60000,
        print_price: parseInt(configs?.print_price) || 20000,
        mobile_price: parseInt(configs?.mobile_price) || 30000,
        mobile_print_price: parseInt(configs?.mobile_print_price) || 10000,
    };
};

// "Giờ vàng": khung giờ đang chạy có giá chụp THẤP hơn giá ngoài khung -> màn Chọn bố cục hiện giá cũ gạch ngang
// + nhãn. Khung tăng giá (cuối tuần đắt hơn) hay giá rẻ đến từ mốc kiểu cũ thì không hiện.
// Trả { giaCu, gia, het: Date } hoặc null.
export const gioVang = (configs, now = new Date()) => {
    try {
        const dang = khungDangChay(configs, now);
        const gia = parseInt(dang?.khung?.price);
        if (!gia) return null;
        const giaCu = giaNgoaiKhung(configs, now).price;
        if (!(gia < giaCu)) return null;
        // Khung liền sau (hoặc khung chồng dài hơn) cùng giá -> giờ vàng còn kéo dài: nhãn "đến HH:MM" lấy giờ hết THẬT,
        // không phải giờ hết của riêng khung đang thắng (trước đây báo hết sớm, khách tưởng sắp lên giá).
        let het = dang.het;
        for (let i = 0; i < 14; i += 1) {
            const tiep = khungDangChay(configs, het);
            if (!tiep || parseInt(tiep.khung.price) !== gia || !(tiep.het > het)) break;
            het = tiep.het;
        }
        return { giaCu, gia, het };
    } catch {
        return null;
    }
};

// Giá từng đoạn trong 7 ngày của tuần chứa `moc` (T2 -> CN), cho bảng xem trước ở Cài đặt. Cắt ngày tại mọi mốc
// giờ có trong lịch rồi hỏi getCurrentPricing ở đầu mỗi đoạn -> đúng tới từng phút, khớp booth.
// Trả [{ ngay: Date, thu: 0..6, doan: [{ tu, den, price, print_price }] }] (tu/den = phút trong ngày).
export const quetTuan = (configs, moc = new Date()) => {
    const cat = new Set([0]);
    const them = (v) => { if (v != null) cat.add(v % PHUT_NGAY); };
    for (const it of docLichGia(configs?.price_schedule)) {
        if (it.kieu === 'khung') {
            them(docPhut(it.tu));
            them(docPhut(it.den));
        } else if (it.repeat === 'daily') {
            const t = dailyTimeOf(it);
            if (t) them(t.h * 60 + t.m);
        } else {
            for (const v of [it.run_at, Number(it.id) > 1.5e12 ? Number(it.id) : null]) {
                const d = v == null ? null : new Date(v);
                if (d && !isNaN(d)) them(d.getHours() * 60 + d.getMinutes());
            }
        }
    }
    const moc_ = [...cat].sort((a, b) => a - b);
    const dauTuan = new Date(moc);
    dauTuan.setHours(0, 0, 0, 0);
    dauTuan.setDate(dauTuan.getDate() - ((dauTuan.getDay() + 6) % 7));

    return Array.from({ length: 7 }, (_, i) => {
        const ngay = new Date(dauTuan);
        ngay.setDate(dauTuan.getDate() + i);
        const doan = [];
        moc_.forEach((tu, j) => {
            const luc = new Date(ngay);
            luc.setHours(0, tu, 0, 0);
            const g = getCurrentPricing(configs, luc);
            const cuoi = doan[doan.length - 1];
            const den = moc_[j + 1] ?? PHUT_NGAY;
            if (cuoi && cuoi.price === g.price && cuoi.print_price === g.print_price) cuoi.den = den;
            else doan.push({ tu, den, price: g.price, print_price: g.print_price });
        });
        return { ngay, thu: ngay.getDay(), doan };
    });
};
