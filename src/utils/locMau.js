// Filter màu ở màn Khung & in. Mỗi filter đổi màu từng điểm ảnh, không cần biết điểm bên cạnh, nên màn hình chỉ tính trên bản
// nhỏ của ảnh, còn lúc in tính MỘT lần trên tờ đã ghép. Trước 0.0.48 tính trên từng ảnh gốc 24 MP mỗi lần khách đổi filter.

// Đường cong 256 mức từ các điểm điều khiển (0..1), nội suy tuyến tính.
const duongCong = (diem) => Uint8ClampedArray.from({ length: 256 }, (_, i) => {
    const x = i / 255;
    const k = diem.findIndex(([x1], n) => n > 0 && x <= x1);
    const [x0, y0] = diem[k - 1];
    const [x1, y1] = diem[k];
    return Math.round((y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)) * 255);
});

// Cổ điển: preset "vintage" của FFmpeg (curves.c) + saturation 0.9, port từ HM Photobooth.
const DO = duongCong([[0, 0.11], [0.42, 0.51], [1, 0.95]]);
const LUC = duongCong([[0, 0], [0.50, 0.48], [1, 1]]);
const LAM = duongCong([[0, 0.22], [0.49, 0.44], [1, 0.80]]);

/** `diem`: hàm (r, g, b, ra) ghi màu mới vào ra[0..2]. Không có `diem` = Gốc. */
export const LOC_MAU = [
    { id: 'normal', name: 'Gốc' },
    {
        id: 'bw',
        name: 'Đen Trắng',
        diem: (r, g, b, ra) => { ra[0] = ra[1] = ra[2] = (r + g + b) / 3; },
    },
    {
        id: 'vintage',
        name: 'Cổ Điển',
        diem: (r0, g0, b0, ra) => {
            const r = DO[r0], g = LUC[g0], b = LAM[b0];
            const sang = 0.299 * r + 0.587 * g + 0.114 * b;
            ra[0] = sang + (r - sang) * 0.9;
            ra[1] = sang + (g - sang) * 0.9;
            ra[2] = sang + (b - sang) * 0.9;
        },
    },
    {
        id: 'sepia',
        name: 'Sepia',
        diem: (r, g, b, ra) => {
            ra[0] = 0.393 * r + 0.769 * g + 0.189 * b;
            ra[1] = 0.349 * r + 0.686 * g + 0.168 * b;
            ra[2] = 0.272 * r + 0.534 * g + 0.131 * b;
        },
    },
];

/** Đổi màu tại chỗ trên mảng RGBA; điểm trong suốt (ngoài ô ảnh) giữ nguyên. */
export function doiMau(loc, p) {
    const { diem } = loc;
    const ra = [0, 0, 0];
    for (let i = 0; i < p.length; i += 4) {
        if (p[i + 3] === 0) continue;
        diem(p[i], p[i + 1], p[i + 2], ra);
        p[i] = ra[0];
        p[i + 1] = ra[1];
        p[i + 2] = ra[2];
    }
}

/** Đổi màu tại chỗ cả một canvas. */
export function doiMauCanvas(canvas, loc) {
    const ctx = canvas.getContext('2d');
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height);
    doiMau(loc, d.data);
    ctx.putImageData(d, 0, 0);
}

/**
 * Một filter gồm những việc gì: `lamDep` (preset làm đẹp cho từng ảnh) rồi `mau` (filter đổi màu). Thứ tự bắt buộc: làm đẹp cần
 * màu da thật để đo và chỉnh tông. Filter màu kèm lớp mịn da nhẹ nhất (natural), vì ảnh mất màu càng lộ khuyết điểm da; đã qua
 * bước Chỉnh ảnh (5.5) thì thôi: da đã làm ở đó, hoặc khách cố ý để Gốc.
 */
export function keHoachLoc(loc, { lamDep = [], daChinhAnh = false } = {}) {
    if (loc.type === 'beauty') return { lamDep: loc.def, mau: null };
    if (!loc.diem) return { lamDep: null, mau: null };
    return { lamDep: daChinhAnh ? null : (lamDep.find((b) => b.id === 'natural')?.def || null), mau: loc };
}
