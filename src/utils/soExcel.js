// Hai bảng từ dongExcel (utils/kyDoanhThu.js) -> file Excel. Nhận thư viện xlsx từ ngoài: trang Doanh thu chỉ tải nó khi bấm xuất.
const TIEN = '#,##0';

function bang(XLSX, dong, { ngay, tien, rong }) {
    const ws = XLSX.utils.aoa_to_sheet(dong);
    for (let r = 1; r < dong.length; r += 1) {
        dong[r].forEach((v, c) => {
            const o = ws[XLSX.utils.encode_cell({ r, c })];
            if (o && typeof v === 'number') o.z = c === 0 ? ngay : tien.includes(c) ? TIEN : '0';
        });
    }
    ws['!cols'] = rong.map((wch) => ({ wch }));
    return ws;
}

export function taoSoExcel(XLSX, { theoNgay, giaoDich }) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, bang(XLSX, theoNgay, { ngay: 'dd/mm/yyyy', tien: [3, 4, 5, 6, 7], rong: [12, 10, 9, 13, 14, 13, 12, 15] }), 'Theo ngày');
    const ws = bang(XLSX, giaoDich, { ngay: 'dd/mm/yyyy hh:mm', tien: [5, 6, 7, 8, 9, 10], rong: [17, 14, 18, 12, 22, 11, 11, 14, 12, 11, 15, 24, 18] });
    ws['!autofilter'] = { ref: ws['!ref'] };
    XLSX.utils.book_append_sheet(wb, ws, 'Giao dịch');
    return wb;
}
