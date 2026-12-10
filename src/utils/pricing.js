// Tính giá hiệu lực hiện tại từ cấu hình + lịch đổi giá (price_schedule).
//
// Mô hình lịch (kiểu "mốc kích hoạt"):
//  - item.repeat === 'daily' : mỗi ngày tới ĐÚNG GIỜ của run_at -> đổi sang giá này, giữ tới mốc kế.
//    item.days (tuỳ chọn) = các thứ được chạy, theo Date.getDay(): 0 = Chủ nhật, 1 = Thứ 2 ... 6 = Thứ 7.
//    Không có days = mọi ngày. Ngày không có trong days thì mốc không kích hoạt -> giá của mốc trước giữ nguyên.
//  - còn lại (once)          : chạy MỘT lần khi đã qua run_at.
// Giá hiệu lực = giá của MỐC ĐÃ KÍCH HOẠT GẦN NHẤT (<= bây giờ). Mốc daily tự lặp qua nửa đêm.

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

export const getCurrentPricing = (configs) => {
    const base = {
        price: parseInt(configs?.price) || 60000,
        print_price: parseInt(configs?.print_price) || 20000,
        mobile_price: parseInt(configs?.mobile_price) || 30000,
        mobile_print_price: parseInt(configs?.mobile_print_price) || 10000,
    };

    if (!configs?.price_schedule) return base;

    try {
        let schedule = configs.price_schedule;
        if (typeof schedule === 'string') schedule = JSON.parse(schedule);
        if (!Array.isArray(schedule) || schedule.length === 0) return base;

        const now = new Date();
        let best = null; // { firedAt: Date, item }
        // Mốc admin đổi GIÁ GỐC (cloud tự đóng khi lưu giá gói / giá in thêm). Mốc 'một lần' đã chạy TRƯỚC
        // đó coi như đã dùng xong, nhường cho giá gốc mới. Không có mốc này, một mốc 'một lần' đã qua đè
        // giá gốc mãi mãi (sửa giá trong Cài đặt không ăn). Mốc hằng ngày KHÔNG bị cắt: giá theo giờ trong
        // ngày vẫn chạy, đổi giá gốc giữa ngày không xoá giờ vàng đang chạy.
        const giaGocLuc = configs?.price_updated_at ? new Date(configs.price_updated_at).getTime() : NaN;

        for (const item of schedule) {
            if (!item || item.enabled === false) continue;

            let firedAt = null;
            if (item.repeat === 'daily') {
                const t = dailyTimeOf(item);
                if (!t) continue;
                const days = Array.isArray(item.days) && item.days.length ? item.days.map(Number) : null;
                // Mốc gần nhất đã qua: lùi từ hôm nay@T về tối đa 7 ngày, lấy ngày đầu tiên đã tới giờ và đúng thứ
                // (giữ giá qua nửa đêm và qua những ngày không chạy). setDate() thay vì trừ 24 h -> đúng cả khi đổi giờ.
                for (let lui = 0; lui <= 7 && !firedAt; lui += 1) {
                    const at = new Date(now);
                    at.setDate(at.getDate() - lui);
                    at.setHours(t.h, t.m, 0, 0);
                    if (at <= now && (!days || days.includes(at.getDay()))) firedAt = at;
                }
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

        if (best) {
            const it = best.item;
            return {
                price: parseInt(it.price) || base.price,
                print_price: parseInt(it.print_price) || base.print_price,
                mobile_price: parseInt(it.mobile_price) || base.mobile_price,
                mobile_print_price: parseInt(it.mobile_print_price) || base.mobile_print_price,
            };
        }
    } catch (e) {
        console.error("Error parsing price schedule:", e);
    }

    return base;
};
