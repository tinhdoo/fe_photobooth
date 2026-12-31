// Đồng hồ phiên theo chặng. `han` = tổng số giây của các chặng ĐÃ VÀO, `daChay` = số giây đã trôi từ lúc vào lượt; còn lại = han -
// daChay nên giờ chặng trước dùng không hết tự cộng sang chặng sau. Quay lại chặng cũ KHÔNG cộng thêm giờ. Tới hạn thì đứng ở đó,
// không trôi tiếp: chặng sau vẫn nhận đủ giờ của nó dù bước đang đứng mất vài giây mới tự hoàn tất.
// Nằm ngoài state của React: mỗi giây chỉ chỗ hiện đồng hồ vẽ lại (useGioConLai), không phải cả màn đang đứng.
export function taoDongHo(daDungSan = 0) {
    let han = 0;
    let daChay = daDungSan;
    let dangChay = false;
    let daVao = new Set();
    const nguoiNghe = new Set();
    const bao = () => nguoiNghe.forEach((f) => f());
    return {
        batDau(daDung = 0) {
            daVao = new Set();
            han = 0;
            daChay = daDung;
            dangChay = true;
            bao();
        },
        /** Gọi được trong lúc render: bước mới dựng lên đã thấy giờ của chặng mới. */
        vaoChang(chang, giay) {
            if (!dangChay || !chang || daVao.has(chang)) return;
            daVao.add(chang);
            han += giay;
        },
        /** Cho nguyên `giay` tính từ bây giờ. */
        themGio(giay) {
            han = daChay + giay;
            bao();
        },
        /** Một giây trôi qua. Trả true đúng lúc vừa hết giờ. */
        nhip() {
            if (daChay >= han) return false;
            daChay += 1;
            bao();
            return daChay >= han;
        },
        conLai: () => (dangChay ? Math.max(0, han - daChay) : 0),
        daChay: () => daChay,
        hetGio: () => dangChay && han > 0 && daChay >= han,
        theoDoi(f) {
            nguoiNghe.add(f);
            return () => nguoiNghe.delete(f);
        },
    };
}
