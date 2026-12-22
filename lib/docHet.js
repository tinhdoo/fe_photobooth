// PostgREST cắt mỗi lần hỏi ở 1000 dòng dù .limit() lớn hơn -> đọc theo trang tới hết (có trần).
// `trang(dau, cuoi)` trả câu truy vấn đã .order() và .range(dau, cuoi).
export async function docHet(trang, toiDa = 50000) {
    const het = [];
    for (let dau = 0; dau < toiDa; dau += 1000) {
        const { data, error } = await trang(dau, dau + 999);
        if (error) throw error;
        het.push(...(data || []));
        if ((data || []).length < 1000) break;
    }
    return het;
}
