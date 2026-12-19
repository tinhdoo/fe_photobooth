import { acceptedJob, requireJob, printImage, withDeadline } from '../../utils/printGuard';
import { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import { motion } from 'framer-motion';
import { useWorkflow, setPendingMediaUpload } from '../../context/WorkflowContext';
import axios from 'axios';
import { drawImageCover } from '../../utils/canvasUtils';
import { Monitor, Edit2, ArrowLeft, AlertCircle, Sticker, RotateCw, Trash2, Move, ChevronLeft, ChevronRight } from 'lucide-react';
import QRCodeStyling from 'qr-code-styling';
import { LAYOUTS } from '../../data/layouts';
import { getDeviceId } from '../../utils/deviceId';
import { batDauDo, chotDoMuot, daGuiDoMuot, ghiLoi, ghiThoiGian } from '../../utils/doMuot';
import { catLuotCho, xoaLuotCho } from '../../utils/khoDoanhThu';
import { vuaGioiHan, thuLai } from '../../utils/guiAnh';

// Cấu hình URL API — dùng chung từ config/api
import { API_URL, CLOUD_API_URL, FRAME_API_URL } from '../../config/api';

const FILTERS = [
    { id: 'normal', name: 'Gốc', filter: null },
    {
        id: 'bw',
        name: 'Đen Trắng',
        filter: (ctx, w, h) => {
            const imageData = ctx.getImageData(0, 0, w, h);
            const data = imageData.data;
            for (let i = 0; i < data.length; i += 4) {
                const avg = (data[i] + data[i + 1] + data[i + 2]) / 3;
                data[i] = data[i + 1] = data[i + 2] = avg;
            }
            ctx.putImageData(imageData, 0, 0);
        }
    },
    // Cổ điển / Vintage — port từ HM Photobooth (FFmpeg: curves=preset=vintage + eq saturation=0.9).
    // Áp TOÀN ẢNH (không dò mặt) -> chất film phai ngả vàng phủ đều cả khung.
    {
        id: 'vintage',
        name: '🎞️ Cổ Điển',
        filter: (ctx, w, h) => {
            // Dựng LUT 256 từ các điểm điều khiển của preset "vintage" (FFmpeg curves.c), nội suy tuyến tính.
            const buildLut = (pts) => {
                const lut = new Uint8ClampedArray(256);
                for (let i = 0; i < 256; i++) {
                    const x = i / 255;
                    let y = pts[pts.length - 1][1];
                    for (let k = 0; k < pts.length - 1; k++) {
                        const [x0, y0] = pts[k];
                        const [x1, y1] = pts[k + 1];
                        if (x >= x0 && x <= x1) { const t = (x - x0) / ((x1 - x0) || 1); y = y0 + (y1 - y0) * t; break; }
                    }
                    lut[i] = Math.round(y * 255);
                }
                return lut;
            };
            const rL = buildLut([[0, 0.11], [0.42, 0.51], [1, 0.95]]);
            const gL = buildLut([[0, 0], [0.50, 0.48], [1, 1]]);
            const bL = buildLut([[0, 0.22], [0.49, 0.44], [1, 0.80]]);
            const img = ctx.getImageData(0, 0, w, h);
            const p = img.data;
            const s = 0.9; // eq saturation=0.9
            for (let i = 0; i < p.length; i += 4) {
                const r = rL[p[i]], g = gL[p[i + 1]], b = bL[p[i + 2]];
                const lum = 0.299 * r + 0.587 * g + 0.114 * b; // giảm bão hòa quanh độ sáng
                p[i] = lum + (r - lum) * s;
                p[i + 1] = lum + (g - lum) * s;
                p[i + 2] = lum + (b - lum) * s;
            }
            ctx.putImageData(img, 0, 0);
        }
    },
    // Sepia — port từ HM Photobooth (ma trận sepia chuẩn). Nâu ấm cổ điển, áp toàn ảnh.
    {
        id: 'sepia',
        name: '🟤 Sepia',
        filter: (ctx, w, h) => {
            const img = ctx.getImageData(0, 0, w, h);
            const p = img.data;
            for (let i = 0; i < p.length; i += 4) {
                const r = p[i], g = p[i + 1], b = p[i + 2];
                p[i] = 0.393 * r + 0.769 * g + 0.189 * b;
                p[i + 1] = 0.349 * r + 0.686 * g + 0.168 * b;
                p[i + 2] = 0.272 * r + 0.534 * g + 0.131 * b;
            }
            ctx.putImageData(img, 0, 0);
        }
    },
    // 3 filter beauty (Natural, Soft Pink, Korean Idol) được nạp động từ /face-filters/ai-filters.json
    // và chèn vào SAU danh sách này lúc chạy (xem state beautyFilters). Bộ hiển thị vẫn đúng 7 ô (grid-cols-7).
];

// Gom cập nhật khi KÉO về đúng 1 lần mỗi khung hình.
// Màn cảm ứng bắn pointermove ~120 lần/giây, trong khi màn hình chỉ vẽ 60 lần/giây. Nếu mỗi sự
// kiện đều setState thì React vẽ lại CẢ cây Edit (9 ô ảnh + khung + sticker) gấp đôi số lần cần
// thiết -> trên máy booth yếu là thấy giật rõ. Chỉ giữ giá trị MỚI NHẤT rồi áp một lần khi trình
// duyệt sắp vẽ: vị trí vẫn chính xác tuyệt đối (không bỏ sót điểm cuối), mà số lần vẽ giảm hẳn.
const createFrameThrottle = () => {
    let raf = 0;
    let pending = null;
    const flush = () => { raf = 0; const fn = pending; pending = null; if (fn) fn(); };
    const schedule = (fn) => { pending = fn; if (!raf) raf = requestAnimationFrame(flush); };
    schedule.cancel = () => { if (raf) cancelAnimationFrame(raf); raf = 0; pending = null; };
    // Áp ngay giá trị đang chờ (gọi khi nhấc tay ra, để không mất điểm cuối cùng).
    schedule.flushNow = () => { if (raf) { cancelAnimationFrame(raf); flush(); } };
    return schedule;
};

// Chờ tối đa `ms`; quá giờ -> reject với lỗi có quaGio = true. Bước gốc vẫn chạy nốt ở nền, kết quả bị bỏ.
// Trước 0.0.24b một ảnh treo khi áp hiệu ứng (MediaPipe kẹt GPU, /api/enhance không trả lời, ảnh không tải
// xong) giữ isFiltering = true mãi -> nút In khoá cứng, hết giờ cũng không tự in được.
const withTimeout = (promise, ms, label = 'Tác vụ') => new Promise((resolve, reject) => {
    const t = setTimeout(() => {
        const err = new Error(`${label} quá ${Math.round(ms / 1000)} giây`);
        err.quaGio = true;
        reject(err);
    }, ms);
    Promise.resolve(promise).then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); },
    );
});
// Hạn cho MỘT ảnh khi áp hiệu ứng. Ảnh đầu còn gồm lúc nạp mô hình nhận diện mặt nên để rộng tay.
const FILTER_PHOTO_TIMEOUT_MS = 30000;

const mapWithConcurrency = async (items, limit, worker) => {
    const results = new Array(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor;
            cursor += 1;
            results[index] = await worker(items[index], index);
        }
    });
    await Promise.all(runners);
    return results;
};

const DraggablePhotoSlot = memo(({ photo, box, index, position, onUpdatePosition, frameConfig }) => {
    const frame = useMemo(() => createFrameThrottle(), []);
    // Vị trí đang kéo giữ trong ref: onPan bắn nhiều lần trong CÙNG một khung hình, mà `position`
    // từ props chỉ đổi sau khi React vẽ lại -> nếu cộng dồn delta vào props thì các delta trong
    // cùng khung hình bị mất, ảnh kéo chậm hơn ngón tay. Cộng dồn vào ref thì không sót delta nào.
    const posRef = useRef(position);

    // Chốt vị trí hiện tại lúc BẮT ĐẦU kéo (không đụng ref trong lúc render).
    const handlePanStart = () => { posRef.current = position; };

    const handlePan = (event, info) => {
        // Natural dragging
        const SENSITIVITY = 0.002;
        const deltaX = info.delta.x;
        const deltaY = info.delta.y;

        const rot = box.innerRotation || 0;
        const rad = (rot * Math.PI) / 180;

        // Inverse rotate deltas to match image's local coordinate system
        const adjustedDx = Math.cos(rad) * deltaX + Math.sin(rad) * deltaY;
        const adjustedDy = -Math.sin(rad) * deltaX + Math.cos(rad) * deltaY;

        const cur = posRef.current;
        const next = {
            x: Math.max(0, Math.min(1, cur.x - (adjustedDx * SENSITIVITY))),
            y: Math.max(0, Math.min(1, cur.y - (adjustedDy * SENSITIVITY))),
        };
        posRef.current = next;
        frame(() => onUpdatePosition(index, next));
    };

    const handlePanEnd = () => {
        frame.flushNow(); // ap not vi tri cuoi, khong mat doan keo cuoi cung
    };

    return (
        <div
            className="absolute overflow-hidden bg-gray-200"
            style={{
                left: `${box.x}%`, top: `${box.y}%`, width: `${box.width}%`, height: `${box.height}%`,
                transform: `rotate(${box.rotation}deg)`, borderRadius: `${frameConfig?.borderRadius || 0}px`,
                containerType: 'size'
            }}
        >
            {photo && (
                <>
                    <div style={{
                        position: 'absolute', top: '50%', left: '50%',
                        width: (box.innerRotation === 90 || box.innerRotation === -90 || box.innerRotation === 270 || box.innerRotation === -270) ? '100cqh' : '100%',
                        height: (box.innerRotation === 90 || box.innerRotation === -90 || box.innerRotation === 270 || box.innerRotation === -270) ? '100cqw' : '100%',
                        transform: `translate(-50%, -50%) rotate(${box.innerRotation || 0}deg)`,
                        pointerEvents: 'none'
                    }}>
                        <img
                            src={photo}
                            className="w-full h-full object-cover select-none"
                            alt="print"
                            style={{
                                objectPosition: `${position.x * 100}% ${position.y * 100}%`
                            }}
                        />
                    </div>
                    {/* Invisible Overlay for Dragging */}
                    <motion.div
                        className="absolute inset-0 z-20 cursor-grab active:cursor-grabbing transition-none"
                        // touchAction none: BẮT BUỘC trên màn cảm ứng. Thiếu nó, trình duyệt coi cú
                        // chạm là cử chỉ cuộn/zoom tiềm năng -> nó "giữ" sự kiện lại vài chục ms rồi
                        // mới nhả, hoặc cướp luôn cử chỉ giữa chừng (pointercancel) -> khách thấy
                        // ảnh khựng rồi nhảy, hoặc kéo được nửa chừng thì tuột.
                        style={{ touchAction: 'none' }}
                        onPanStart={handlePanStart}
                        onPan={handlePan}
                        onPanEnd={handlePanEnd}
                        title="Kéo để căn chỉnh ảnh"
                    />
                </>
            )}
        </div>
    );
});

// Không khung: nền trắng, ảnh xếp lưới của bố cục. Dùng khi không khung nào tải được.
const KHUNG_TRON = { id: 'none', name: 'None', color: '#ffffff', image: null };
// Cấu hình khung có ít nhất một ô ảnh.
const coO = (cfg) => Array.isArray(cfg?.boxes) && cfg.boxes.some((b) => b && b.type !== 'qr');

const Edit = () => {
    const { nextStep, prevStep, resetSession, sessionData, updateSessionData, isSessionActive, timeLeft, timedOut, configs, photoEditOn } = useWorkflow();
    const primaryTextColor = configs?.brand_text_primary || '#7B5E43';
    const captureRef = useRef(null);
    // --- STATE ---
    // Tối ưu: Sử dụng useMemo để tránh tạo tham chiếu mới mỗi lần render gây lặp vô tận
    const photos = useMemo(() => {
        const rawPhotos = (sessionData.photos?.length > 0 ? sessionData.photos : sessionData.selectedPhotos) || [];
        // KHÔNG filter(Boolean): GIỮ NGUYÊN vị trí ô. Trước đây dồn null làm LỆCH CHỈ SỐ -> box.photoIndex
        // trỏ sai ô -> ô cuối RỖNG + ô giữa sai ảnh + ảnh gốc lệch theo rawSource (đúng lỗi mất ô).
        // Ô null giờ căn đúng vị trí (draw tự bỏ qua null); filteredPhotos map 1:1 giữ null nên vẫn khớp.
        // Ảnh đã làm đẹp ở bước Chỉnh ảnh (5.5) thay cho ảnh gốc ở mọi chỗ: khung, bản in, ảnh lẻ trong album.
        const edits = sessionData.photoEdits || {};
        return rawPhotos.map((p) => {
            const url = (typeof p === 'object' && p?.url) ? p.url : p;
            return (url && edits[url]?.url) || url;
        });
    }, [sessionData.photos, sessionData.selectedPhotos, sessionData.photoEdits]);

    // Positions state for panning (Array of {x, y})
    // Initialize with 0.5 (center) for all logical slots
    const [photoPositions, setPhotoPositions] = useState(() =>
        Array(10).fill({ x: 0.5, y: 0.5 })
    );

    const filterCacheRef = useRef(new Map());
    const filterRunRef = useRef(0);

    const updatePhotoPosition = useCallback((index, pos) => {
        setPhotoPositions(prev => {
            const next = [...prev];
            next[index] = pos;
            return next;
        });
    }, []);

    const sessionLayout = sessionData.layout || { id: 'strip_4' };
    const layout = LAYOUTS.find(l => l.id === sessionLayout.id) || sessionLayout;

    const [selectedFilter, setSelectedFilter] = useState(FILTERS[0]);
    const [beautyFilters, setBeautyFilters] = useState([]); // 5 preset beauty nạp từ JSON
    const [filteredPhotos, setFilteredPhotos] = useState(photos); // Init with original photos

    // Nạp danh sách beauty preset (Natural / Soft Pink / Glass Skin / Korean Idol / Studio).
    useEffect(() => {
        let alive = true;
        import('../../faceFilter/ai/applyBeauty.js')
            .then(({ loadBeautyPresets }) => loadBeautyPresets())
            .then((list) => {
                if (!alive) return;
                setBeautyFilters(list.map((def) => ({ id: def.id, name: def.name, type: 'beauty', def })));
            })
            .catch((e) => console.error('Không tải được beauty preset:', e));
        return () => { alive = false; };
    }, []);

    // Danh sách filter hiển thị = base (Gốc, Đen Trắng) + 5 beauty.
    // Bật bước Chỉnh ảnh (5.5) thì làm đẹp đã xong ở đó: Edit chỉ còn filter màu (không hiện preset làm đẹp).
    const allFilters = useMemo(() => (photoEditOn ? FILTERS : [...FILTERS, ...beautyFilters]), [beautyFilters, photoEditOn]);

    // === STICKER: khách dán icon (từ cloud) lên ảnh khung, tự kéo/phóng/xoay ===
    const [stickerIcons, setStickerIcons] = useState([]);   // icon do admin quản lý
    const [stickers, setStickers] = useState([]);           // {id,url,ratio,x,y,size,rot} (x,y,size theo % khung)
    const [selectedSticker, setSelectedSticker] = useState(null);
    const [stickerPage, setStickerPage] = useState(0);
    const stickerDragRef = useRef(null);
    const stickerSeq = useRef(0);

    // Phân trang sticker: 1 hàng, dùng mũi tên ‹ › giống chọn frame.
    const STICKERS_PER_PAGE = 8;
    const totalStickerPages = Math.max(1, Math.ceil(stickerIcons.length / STICKERS_PER_PAGE));
    const displayedStickers = stickerIcons.slice(stickerPage * STICKERS_PER_PAGE, (stickerPage + 1) * STICKERS_PER_PAGE);
    const nextStickerPage = () => setStickerPage((p) => (p + 1) % totalStickerPages);
    const prevStickerPage = () => setStickerPage((p) => (p - 1 + totalStickerPages) % totalStickerPages);

    useEffect(() => {
        axios.get(`${CLOUD_API_URL}/api/frames?kind=sticker`)
            .then((res) => setStickerIcons(Array.isArray(res.data) ? res.data : []))
            .catch(() => {});
    }, []);

    const addSticker = (icon) => {
        const img = new Image();
        img.onload = () => {
            const ratio = (img.naturalHeight || 1) / (img.naturalWidth || 1);
            const id = `st${++stickerSeq.current}`;
            setStickers((p) => [...p, { id, url: icon.url, ratio, x: 50, y: 45, size: 22, rot: 0 }]);
            setSelectedSticker(id);
        };
        img.src = icon.url;
    };

    const removeSticker = (id) => {
        setStickers((p) => p.filter((s) => s.id !== id));
        setSelectedSticker((cur) => (cur === id ? null : cur));
    };

    const stickerFrame = useMemo(() => createFrameThrottle(), []);

    const onStickerMove = useCallback((e) => {
        const d = stickerDragRef.current;
        if (!d) return;
        // Đọc toạ độ ngón tay NGAY (giá trị này chỉ đúng tại thời điểm sự kiện), còn việc
        // setState thì hoãn tới nhịp vẽ kế tiếp.
        const cx = e.clientX, cy = e.clientY;
        stickerFrame(() => {
            if (d.mode === 'move') {
                const nx = d.x + ((cx - d.sx) / d.w) * 100;
                const ny = d.y + ((cy - d.sy) / d.h) * 100;
                setStickers((p) => p.map((s) => s.id === d.id ? { ...s, x: Math.max(0, Math.min(100, nx)), y: Math.max(0, Math.min(100, ny)) } : s));
            } else {
                const dx = cx - d.cx, dy = cy - d.cy;
                const dist = Math.hypot(dx, dy);
                const diag = Math.sqrt(1 + d.ratio * d.ratio);
                const size = Math.max(4, Math.min(140, (2 * dist) / (d.w * diag) * 100));
                const rot = Math.atan2(dy, dx) * 180 / Math.PI - 45;
                setStickers((p) => p.map((s) => s.id === d.id ? { ...s, size, rot } : s));
            }
        });
    }, [stickerFrame]);

    const onStickerUp = useCallback(() => {
        stickerFrame.flushNow(); // áp nốt vị trí cuối cùng trước khi kết thúc
        stickerDragRef.current = null;
        window.removeEventListener('pointermove', onStickerMove);
        window.removeEventListener('pointerup', onStickerUp);
    }, [onStickerMove, stickerFrame]);

    const startStickerDrag = (e, s, mode) => {
        e.stopPropagation();
        setSelectedSticker(s.id);
        const rect = captureRef.current.getBoundingClientRect();
        if (mode === 'move') {
            stickerDragRef.current = { mode, id: s.id, sx: e.clientX, sy: e.clientY, x: s.x, y: s.y, w: rect.width, h: rect.height };
        } else {
            stickerDragRef.current = { mode, id: s.id, cx: rect.left + (s.x / 100) * rect.width, cy: rect.top + (s.y / 100) * rect.height, w: rect.width, ratio: s.ratio };
        }
        window.addEventListener('pointermove', onStickerMove);
        window.addEventListener('pointerup', onStickerUp);
    };
    const [frames, setFrames] = useState([]);
    // Đã tải xong danh sách frame + áp frame mặc định chưa? Dùng để CHẶN nút In cho tới lúc đó,
    // tránh race "chụp xong ấn in luôn" khi selectedFrame còn = 'none' -> in/album mất frame.
    const [framesLoaded, setFramesLoaded] = useState(false);
    const [selectedFrame, setSelectedFrame] = useState(KHUNG_TRON);
    const selectedFrameRef = useRef(selectedFrame);
    // Cache config (boxes) theo frameId để đổi frame không phải fetch lại mỗi lần -> hết delay
    const frameConfigCacheRef = useRef(new Map());
    const [frameConfig, setFrameConfig] = useState({ boxes: [] });
    // Ref bám theo frameConfig -> lệnh IN (kể cả tự in khi hết giờ) luôn đọc config ô MỚI NHẤT,
    // tránh in bằng closure cũ (boxes rỗng) khiến ảnh xếp lưới mặc định lệch với khung overlay.
    const frameConfigRef = useRef({ boxes: [] });
    const [isUploading, setIsUploading] = useState(false);
    const [isFiltering, setIsFiltering] = useState(false);
    const [errorDialog, setErrorDialog] = useState({ show: false, title: '', message: '' });
    // Đang tải cấu hình ô của khung vừa chọn -> khoá In (in lúc này là vẽ theo lưới mặc định, lệch ô).
    const [dangTaiKhung, setDangTaiKhung] = useState(false);

    // Preview QR Code State
    const [previewQrUrl, setPreviewQrUrl] = useState(null);

    // DEBUG: Log on mount to verify photos data
    useEffect(() => {
        console.log('===== EDIT COMPONENT MOUNT DEBUG =====');
        console.log('1. sessionData.photos:', sessionData.photos);
        console.log('2. sessionData.selectedPhotos:', sessionData.selectedPhotos);
        console.log('3. photos constant:', photos);
        console.log('4. photos length:', photos.length);
        console.log('5. filteredPhotos state:', filteredPhotos);
        console.log('6. layout:', layout);
        console.log('=====================================');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const cache = filterCacheRef.current;
        return () => {
            cache.forEach((url) => {
                if (typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url);
            });
            cache.clear();
        };
    }, []);

    // Pagination
    const [currentPage, setCurrentPage] = useState(0);
    const ITEMS_PER_PAGE = 10;
    const totalPages = Math.ceil(frames.length / ITEMS_PER_PAGE);
    // Kẹp trang: danh sách khung ngắn lại (tải lại) thì không đứng ở trang trống.
    const trangKhung = Math.min(currentPage, Math.max(totalPages - 1, 0));
    const displayedFrames = frames.slice(trangKhung * ITEMS_PER_PAGE, (trangKhung + 1) * ITEMS_PER_PAGE);
    // Nút chuyển trang khung / sticker: tròn, nền trắng, mũi tên đậm -> dễ thấy và dễ bấm trên màn cảm
    // ứng (trước đây là ký tự ‹ › mảnh). Chỉ hiện khi có từ 2 trang trở lên.
    const NUT_TRANG_KHUNG = 'flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-2 border-[#7B5E43]/30 bg-white/95 text-[#7B5E43] shadow-lg transition-transform active:scale-90';
    const NUT_TRANG_STICKER = 'flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-2 border-[#7B5E43]/30 bg-white/95 text-[#7B5E43] shadow-md transition-transform active:scale-90';

    const nextPage = () => setCurrentPage((prev) => (Math.min(prev, totalPages - 1) + 1) % totalPages);
    const prevPage = () => setCurrentPage((prev) => (Math.min(prev, totalPages - 1) - 1 + totalPages) % totalPages);

    // Vuốt cảm ứng kéo trái/phải để đổi trang frame (vẫn giữ mũi tên ‹ ›). dragged: chặn chọn
    // nhầm frame khi thả tay sau khi vuốt.
    const frameSwipeRef = useRef({ x: 0, dragged: false });
    const onFrameSwipeStart = (e) => { frameSwipeRef.current = { x: e.touches[0].clientX, dragged: false }; };
    const onFrameSwipeMove = (e) => {
        if (Math.abs(e.touches[0].clientX - frameSwipeRef.current.x) > 10) frameSwipeRef.current.dragged = true;
    };
    const onFrameSwipeEnd = (e) => {
        if (totalPages <= 1) return;
        const dx = e.changedTouches[0].clientX - frameSwipeRef.current.x;
        if (Math.abs(dx) > 50) {
            if (dx < 0) nextPage();   // vuốt sang trái -> trang sau
            else prevPage();          // vuốt sang phải -> trang trước
        }
    };

    // Overlays
    const [qrSettings, setQrSettings] = useState({ show: false, x: 50, y: 50, size: 15 });
    const [dateSettings, setDateSettings] = useState({ show: false, x: 90, y: 90, fontSize: 14, color: '#000000' });

    // --- EFFECTS ---

    // 1. Fetch Frames
    useEffect(() => {
        const fetchFrames = async () => {
            try {
                const layoutId = layout.id || 'strip_4';
                // Có hạn: không trả lời thì framesLoaded không bao giờ bật -> nút In khoá mãi (0.0.24b).
                const res = await axios.get(`${FRAME_API_URL}/api/frames`, { params: { layout: layoutId }, timeout: 15000 });
                // has_config === false: khung admin mới tải lên, chưa đặt ô ảnh (cloud cũ không trả trường này).
                const allFrames = (Array.isArray(res.data) ? res.data : []).filter((f) => f.has_config !== false);
                setFrames(allFrames);

                // Prefetch config + preload ảnh cho TẤT CẢ frame (chạy nền) -> đổi frame về sau là tức thì. Chạy SAU khi khung mặc định đã
                // có ô ảnh (hoặc 1,5 s): dồn mấy chục lượt tải cùng lúc thì chính khung đầu lên chậm, nút In mở chậm theo.
                let daTaiTruoc = false;
                const taiTruoc = () => { if (daTaiTruoc) return; daTaiTruoc = true; allFrames.forEach((f) => {
                    if (f.url) { const im = new Image(); im.src = f.url; } // warm cache ảnh frame
                    if (f.url && f.layout && f.name && !frameConfigCacheRef.current.has(f.id)) {
                        axios.get(`${FRAME_API_URL}/api/frames`, { params: { layout: f.layout, name: f.name, resource: 'config' }, timeout: 8000 })
                            .then((cfgRes) => { if (coO(cfgRes.data)) frameConfigCacheRef.current.set(f.id, cfgRes.data); })
                            .catch(() => {});
                    }
                }); };
                setTimeout(taiTruoc, 1500);

                if (allFrames.length > 0) {
                    // Danh sách tải LẠI giữa lượt (admin sửa khung -> frame_revision đổi): giữ khung khách đang
                    // chọn nếu nó còn trong danh sách mới, chỉ về khung đầu khi khung đó đã bị xoá. Trước 0.0.24
                    // luôn về khung đầu -> khách đang chỉnh bỗng mất khung đã chọn, có khi in luôn khung khác.
                    const dangChon = selectedFrameRef.current;
                    const conKhung = dangChon && dangChon.id !== 'none'
                        ? allFrames.find((f) => f.id === dangChon.id)
                        : null;
                    // CHỜ áp xong frame mặc định (gồm cả config ô) rồi mới cho phép In -> ảnh in
                    // luôn có frame dù khách bấm in ngay.
                    // Khung không đọc được ô ảnh thì thử khung kế, hết thì in không khung: khách đã trả tiền phải in được.
                    const han = Date.now() + 12000;
                    let duoc = false;
                    let vuaDat = null;
                    // Trong lúc chờ, khách đã tự chạm khung khác -> giữ khung của khách, thôi thử.
                    const khachDaChon = () => vuaDat && selectedFrameRef.current?.id !== vuaDat.id;
                    for (const f of [conKhung, ...allFrames.filter((k) => k !== conKhung)].filter(Boolean).slice(0, 4)) {
                        vuaDat = f;
                        duoc = await handleSelectFrame(f);
                        taiTruoc();
                        if (duoc || khachDaChon() || Date.now() > han) break;
                    }
                    if (!duoc && !khachDaChon()) {
                        ghiLoi('khung_loi', 'Không đọc được ô ảnh của khung nào, in không khung');
                        await handleSelectFrame(KHUNG_TRON);
                    }
                }
            } catch (error) {
                console.error("Error fetching frames:", error);
                setFrames([]);
            } finally {
                setFramesLoaded(true); // cho phép In (có frame hoặc layout không có frame nào)
            }
        };
        fetchFrames();
    }, [layout.id, configs?.frame_revision]);

    useEffect(() => {
        selectedFrameRef.current = selectedFrame;
    }, [selectedFrame]);

    useEffect(() => {
        frameConfigRef.current = frameConfig;
    }, [frameConfig]);

    // 2. Generate Preview QR Code (Local generation instead of external API)
    useEffect(() => {
        if (qrSettings.show) {
            const qrCode = new QRCodeStyling({
                width: 200,
                height: 200,
                data: 'PREVIEW-DATA',
                margin: 10,
                qrOptions: { errorCorrectionLevel: 'L' },
                dotsOptions: { color: "#000000", type: "square" },
                cornersSquareOptions: { type: "extra-rounded", color: "#000000" },
                cornersDotOptions: { type: "dot", color: "#000000" }
            });
            qrCode.getRawData("png").then((buffer) => {
                const url = URL.createObjectURL(buffer);
                setPreviewQrUrl(url);
            }).catch(err => console.error(err));
        }
    }, [qrSettings.show]);

    // 3. Filter Logic
    useEffect(() => {
        let isMounted = true;
        const runId = filterRunRef.current + 1;
        filterRunRef.current = runId;

        const applyFilterToPhotos = async () => {
            if (selectedFilter.id === 'normal') {
                if (isMounted) setFilteredPhotos(photos);
                return;
            }

            // Client-side Filters
            if (selectedFilter.filter) {
                // Đen Trắng / Cổ Điển / Sepia trước đây CHỈ đổi màu, không dò mặt -> khách chọn
                // đen trắng là mặt mộc hoàn toàn, mà ảnh mất màu lại càng lộ khuyết điểm da.
                // Giờ chạy tầng làm đẹp (mức Natural) TRƯỚC rồi mới đổi màu. Thứ tự bắt buộc:
                // làm đẹp cần màu da thật để đo và chỉnh tông.
                // 'natural' = mức làm đẹp nhẹ nhất. Để nguyên chuỗi ở đây (không import hằng số từ
                // applyBeauty.js) vì module đó nạp ĐỘNG — import tĩnh sẽ kéo cả MediaPipe vào
                // bundle chính, làm màn hình đầu tiên của booth nặng thêm vô ích.
                // Bước Chỉnh ảnh (5.5) đang bật: da đã được làm (hoặc khách cố ý để Gốc) -> chỉ đổi màu.
                const skinDef = photoEditOn ? null : (beautyFilters.find((b) => b.id === 'natural')?.def || null);
                // Tầng làm đẹp quá giờ ở một ảnh = đang kẹt -> các ảnh sau chỉ đổi màu, không chờ thêm. Đổi màu
                // cũng quá giờ (GPU kẹt) -> các ảnh sau giữ ảnh gốc.
                let treo = false;
                let treoMau = false;
                setIsFiltering(true);
                try {
                    const filtered = await mapWithConcurrency(photos, skinDef ? 1 : 2, async (photoSrc) => {
                        if (!photoSrc) return null;
                        // Khoá cache tách bản CÓ và KHÔNG có tầng làm đẹp: preset 'natural' nạp sau lần bấm filter
                        // đầu tiên thì bản chỉ-đổi-màu đã vào cache; lần chạy lại khi preset nạp xong phải làm
                        // lại có làm đẹp, không trả bản cũ.
                        const cacheKey = `${selectedFilter.id}:${skinDef ? 'da' : 'mau'}:${photoSrc}`;
                        if (filterCacheRef.current.has(cacheKey)) return filterCacheRef.current.get(cacheKey);

                        if (skinDef && !treo) {
                            try {
                                const { applyBeautyToImage } = await withTimeout(import('../../faceFilter/ai/applyBeauty.js'), FILTER_PHOTO_TIMEOUT_MS, 'Nạp bộ làm đẹp');
                                const url = await withTimeout(applyBeautyToImage(photoSrc, skinDef, { after: selectedFilter.filter }), FILTER_PHOTO_TIMEOUT_MS, 'Làm đẹp + đổi màu');
                                filterCacheRef.current.set(cacheKey, url);
                                return url;
                            } catch (e) {
                                if (e?.quaGio) treo = true;
                                console.error('Lam dep + doi mau that bai, lui ve chi doi mau:', e);
                                // rơi xuống nhánh chỉ-đổi-màu bên dưới
                            }
                        }
                        if (treoMau) return photoSrc;

                        return withTimeout(new Promise((resolve) => {
                            const img = new Image();
                            img.crossOrigin = 'anonymous'; // Important for CORS
                            img.onload = () => {
                                // Lỗi khi vẽ (ảnh quá lớn -> getContext trả null...) trước đây làm Promise treo mãi.
                                try {
                                    const canvas = document.createElement('canvas');
                                    canvas.width = img.width;
                                    canvas.height = img.height;
                                    const ctx = canvas.getContext('2d');
                                    ctx.drawImage(img, 0, 0);
                                    selectedFilter.filter(ctx, canvas.width, canvas.height);
                                    canvas.toBlob((blob) => {
                                        if (!blob) {
                                            resolve(photoSrc);
                                            return;
                                        }
                                        const url = URL.createObjectURL(blob);
                                        filterCacheRef.current.set(cacheKey, url);
                                        resolve(url);
                                    }, 'image/jpeg', 0.9);
                                } catch (e) {
                                    console.error('Doi mau that bai:', e);
                                    resolve(photoSrc);
                                }
                            };
                            img.onerror = () => resolve(photoSrc);
                            img.src = photoSrc;
                        }), FILTER_PHOTO_TIMEOUT_MS, 'Đổi màu').catch((e) => {
                            if (e?.quaGio) treoMau = true;
                            console.error(e);
                            return photoSrc;
                        });
                    });
                    if (isMounted && filterRunRef.current === runId) setFilteredPhotos(filtered);
                } finally {
                    if (isMounted && filterRunRef.current === runId) setIsFiltering(false);
                }
                return;
            }

            // Beauty Filters (xử lý ngay trên máy: nhận diện mặt + warp + làm đẹp)
            if (selectedFilter.type === 'beauty') {
                setIsFiltering(true);
                try {
                    const { applyBeautyToImage } = await withTimeout(import('../../faceFilter/ai/applyBeauty.js'), FILTER_PHOTO_TIMEOUT_MS, 'Nạp bộ làm đẹp');
                    // Một ảnh quá giờ = bộ làm đẹp đang kẹt -> các ảnh sau giữ ảnh gốc luôn, không chờ thêm
                    // 30 giây cho từng ảnh.
                    let treo = false;
                    const filtered = await mapWithConcurrency(photos, 1, async (photoSrc) => {
                        if (!photoSrc) return null;
                        const cacheKey = `${selectedFilter.id}:${photoSrc}`;
                        if (filterCacheRef.current.has(cacheKey)) return filterCacheRef.current.get(cacheKey);
                        if (treo) return photoSrc;
                        try {
                            const url = await withTimeout(applyBeautyToImage(photoSrc, selectedFilter.def), FILTER_PHOTO_TIMEOUT_MS, 'Làm đẹp');
                            filterCacheRef.current.set(cacheKey, url);
                            return url;
                        } catch (e) {
                            if (e?.quaGio) treo = true;
                            console.error('Beauty filter error', e);
                            return photoSrc;
                        }
                    });
                    if (isMounted && filterRunRef.current === runId) setFilteredPhotos(filtered);
                } catch (err) {
                    // Không nạp được bộ làm đẹp -> hiện ảnh gốc, không giữ ảnh của filter chọn trước đó.
                    console.error('Beauty filter failed', err);
                    if (isMounted && filterRunRef.current === runId) setFilteredPhotos(photos);
                } finally {
                    if (isMounted && filterRunRef.current === runId) setIsFiltering(false);
                }
                return;
            }

            // Backend Filters
            if (selectedFilter.type === 'backend') {
                setIsFiltering(true);
                try {
                    let treo = false; // một ảnh quá giờ -> các ảnh sau giữ ảnh gốc luôn
                    const filtered = await mapWithConcurrency(photos, 2, async (photoSrc, index) => {
                        if (!photoSrc) return null;
                        const cacheKey = `${selectedFilter.id}:${photoSrc}`;
                        if (filterCacheRef.current.has(cacheKey)) return filterCacheRef.current.get(cacheKey);
                        if (treo) return photoSrc;

                        try {
                            const response = await withTimeout(fetch(photoSrc), FILTER_PHOTO_TIMEOUT_MS, 'Đọc ảnh');
                            const blob = await response.blob();
                            const formData = new FormData();
                            formData.append('photo', blob, `photo_${index}.jpg`);
                            formData.append('filter_type', selectedFilter.id);

                            const res = await axios.post(`${API_URL}/api/enhance`, formData, {
                                headers: { 'Content-Type': 'multipart/form-data' },
                                timeout: FILTER_PHOTO_TIMEOUT_MS,
                            });
                            const filteredUrl = `${res.data.url}?t=${Date.now()}`;
                            filterCacheRef.current.set(cacheKey, filteredUrl);
                            return filteredUrl;
                        } catch (e) {
                            if (e?.quaGio || ['ECONNABORTED', 'ETIMEDOUT'].includes(e?.code)) treo = true;
                            console.error("Backend filter error", e);
                            return photoSrc;
                        }
                    });
                    if (isMounted && filterRunRef.current === runId) setFilteredPhotos(filtered);
                } catch (err) {
                    console.error("Backend filter failed", err);
                } finally {
                    if (isMounted && filterRunRef.current === runId) setIsFiltering(false);
                }
            }
        };

        applyFilterToPhotos();
        return () => { isMounted = false; };
        // beautyFilters: các filter đổi màu (Đen Trắng/Cổ Điển/Sepia) nay cần preset 'natural' để
        // mịn da trước. Preset nạp BẤT ĐỒNG BỘ từ ai-filters.json, nên nếu khách bấm filter ngay
        // khi vừa vào màn hình thì lúc đó danh sách còn rỗng -> phải chạy lại khi nạp xong.
    }, [selectedFilter, photos, beautyFilters, photoEditOn]);

    // 4. Auto Complete on Timeout (Modified to include offsets if we want auto-print? No, user is idle)
    const isPrintingRef = useRef(false);
    const daThuLaiGhepRef = useRef(false); // ghép ảnh lỗi lúc tự in: đã thử lại với đúng khung một lần
    useEffect(() => {
        // CHỜ khung load + áp XONG (framesLoaded chỉ = true SAU khi mount đã await chọn frame[0] +
        // áp config ô). In trước lúc này -> khung/ô chưa áp -> layout HỎNG/LỆCH Ô (đã gặp ở mini-special
        // khi hết giờ). Khi framesLoaded=true thì frameConfig đã được commit -> handlePrint (closure của
        // render này) đọc đúng khung. Gọi THẲNG handlePrint (KHÔNG dùng setTimeout(handlePrint) vì bản
        // đó đóng băng frameConfig CŨ -> vẽ sai ô).
        if (!timedOut || isPrintingRef.current || !framesLoaded || isFiltering || dangTaiKhung) return;
        console.log("Timeout: Auto-printing...");
        isPrintingRef.current = true;
        (async () => {
            // AN TOÀN THÊM: nếu đang chọn 1 frame THẬT (có ảnh/layout/name) nhưng config ô CHƯA có
            // (fetch lỗi/chậm) -> tải lại + chờ áp trước khi in. Nếu không, drawComposite rơi vào lưới
            // mặc định trong khi vẫn phủ ảnh khung -> ảnh LỆCH Ô như khách phản ánh khi hết giờ.
            const f = selectedFrameRef.current;
            const needConfig = f && f.url && f.layout && f.name && !coO(frameConfigRef.current);
            let duoc = true;
            if (needConfig) {
                duoc = await handleSelectFrame(f);
                await new Promise((r) => setTimeout(r, 200)); // chờ state/ref commit
            }
            handlePrintRef.current({ tuDong: true, khongKhung: !duoc });
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [timedOut, framesLoaded, isFiltering, dangTaiKhung]);


    // Hết giờ mà chưa in được (máy in tắt, backend bận...) và 45 giây không ai chạm: tự thử lại, lặp tới khi in được. Dùng lại
    // đúng mã lượt nên backend không in trùng. KHÔNG dựa vào hộp thoại lỗi: khách bấm "Đã hiểu" rồi bỏ đi thì booth đứng mãi ở
    // đây, máy in sửa xong cũng không in. Đang bận / đã in / khách đang thao tác thì tính lại từ đầu.
    const chuaInRef = useRef(false);
    chuaInRef.current = framesLoaded && !isUploading && !isFiltering && !dangTaiKhung && !errorDialog.daIn && !sessionData.printedSessionId;
    useEffect(() => {
        if (!timedOut) return undefined;
        let moc = Date.now();
        const cham = () => { moc = Date.now(); };
        window.addEventListener('pointerdown', cham, { capture: true, passive: true });
        const t = setInterval(() => {
            if (!chuaInRef.current) { moc = Date.now(); return; }
            if (Date.now() - moc < 45 * 1000) return;
            moc = Date.now();
            setErrorDialog({ show: false, title: '', message: '' });
            handlePrintRef.current({ tuDong: true });
        }, 1000);
        return () => { clearInterval(t); window.removeEventListener('pointerdown', cham, { capture: true }); };
    }, [timedOut]);

    // Lỗi lưu ảnh SAU khi đã in mà không ai bấm gì (khách đã cầm ảnh đi) -> 2 phút sau tự về trang chủ,
    // không để booth đứng ở hộp thoại lỗi. Deps chỉ cờ hộp thoại: resetSession đổi tham chiếu mỗi giây
    // (đồng hồ phiên) sẽ làm hẹn giờ đặt lại mãi (xem Result.jsx).
    useEffect(() => {
        if (!errorDialog.show || !errorDialog.daIn) return undefined;
        const t = setTimeout(() => { resetSession(); }, 2 * 60 * 1000);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [errorDialog.show, errorDialog.daIn]);

    // --- HANDLERS ---

    // FIX RACE CONDITION: Sử dụng biến kiểm tra ID để đảm bảo config khớp với frame đang chọn
    const handleSelectFrame = async (frame) => {
        setSelectedFrame(frame);
        selectedFrameRef.current = frame;
        setDangTaiKhung(false);

        // Frame màu trơn / none -> không có config layout
        if (!(frame.url && frame.layout && frame.name)) {
            setFrameConfig({ boxes: [] });
            return true;
        }

        const cache = frameConfigCacheRef.current;

        // Đã có config trong cache -> áp ngay, KHÔNG clear (tránh nhấp nháy) và KHÔNG fetch
        if (cache.has(frame.id)) {
            setFrameConfig(cache.get(frame.id) || { boxes: [] });
            return true;
        }

        // Lần đầu của frame này: clear tạm rồi fetch + cache lại
        setFrameConfig({ boxes: [] });
        setDangTaiKhung(true);
        try {
            const res = await axios.get(`${FRAME_API_URL}/api/frames`, {
                params: { layout: frame.layout, name: frame.name, resource: 'config' },
                // Không trả lời -> "Đang tải khung..." khoá nút In mãi (0.0.24b). Lỗi/quá giờ xử lý như lỗi mạng.
                timeout: 8000,
            });
            // KHÔNG nhớ bản rỗng: khách chọn lại khung này thì phải được tải lại.
            const duoc = coO(res.data);
            if (duoc) cache.set(frame.id, res.data);

            // Chỉ update nếu frame đang chọn vẫn là frame này (tránh race condition)
            if (selectedFrameRef.current.id === frame.id && res.data) {
                setFrameConfig(res.data);
            }
            return duoc;
        } catch (error) {
            console.error("Error fetching config:", error);
            return false;
        } finally {
            // Khách đã chọn khung khác trong lúc tải -> lần chọn đó tự lo cờ của nó.
            if (selectedFrameRef.current?.id === frame.id) setDangTaiKhung(false);
        }
    };

    const handleDrag = (e, type) => {
        const container = captureRef.current;
        if (!container) return;

        // Support both mouse and touch
        const getClientPos = (evt) => {
            if (evt.touches && evt.touches.length > 0) return { x: evt.touches[0].clientX, y: evt.touches[0].clientY };
            if (evt.changedTouches && evt.changedTouches.length > 0) return { x: evt.changedTouches[0].clientX, y: evt.changedTouches[0].clientY };
            return { x: evt.clientX, y: evt.clientY };
        };

        // Lệch giữa ngón tay và TÂM của QR/ngày lúc bắt đầu kéo -> giữ điểm cầm cố định dưới ngón
        // tay (không nhảy tâm về ngón tay khi chạm).
        const startPos = getClientPos(e);
        const startRect = container.getBoundingClientRect();
        const cur = type === 'qr' ? qrSettings : dateSettings;
        const offX = startPos.x - (startRect.left + (cur.x / 100) * startRect.width);
        const offY = startPos.y - (startRect.top + (cur.y / 100) * startRect.height);

        // Kích thước khung ĐO MỘT LẦN lúc bắt đầu kéo. Trước đây đọc getBoundingClientRect() ở
        // MỖI lần di chuyển -> ép trình duyệt tính lại layout ~120 lần/giây trong lúc đang kéo
        // (layout thrashing), chính là thứ gây khựng. Khung không đổi kích thước khi đang kéo;
        // nếu có xoay màn hình/đổi cỡ thì lần kéo sau đo lại.
        let rect = startRect;
        const onResize = () => { rect = container.getBoundingClientRect(); };
        window.addEventListener('resize', onResize);

        const frame = createFrameThrottle();
        const moveHandler = (moveEvent) => {
            // Chặn cuộn trang/cử chỉ mặc định khi đang kéo -> hết giật, vị trí không lệch.
            if (moveEvent.cancelable) moveEvent.preventDefault();
            const pos = getClientPos(moveEvent);
            frame(() => {
                let newX = ((pos.x - offX - rect.left) / rect.width) * 100;
                let newY = ((pos.y - offY - rect.top) / rect.height) * 100;

                // Clamp 0-100
                newX = Math.max(0, Math.min(100, newX));
                newY = Math.max(0, Math.min(100, newY));

                if (type === 'qr') setQrSettings(p => ({ ...p, x: newX, y: newY }));
                else setDateSettings(p => ({ ...p, x: newX, y: newY }));
            });
        };

        const upHandler = () => {
            frame.flushNow(); // áp nốt vị trí cuối cùng
            window.removeEventListener('resize', onResize);
            document.removeEventListener('mousemove', moveHandler);
            document.removeEventListener('mouseup', upHandler);
            document.removeEventListener('touchmove', moveHandler);
            document.removeEventListener('touchend', upHandler);
        };

        document.addEventListener('mousemove', moveHandler);
        document.addEventListener('mouseup', upHandler);
        document.addEventListener('touchmove', moveHandler, { passive: false });
        document.addEventListener('touchend', upHandler);
    };

    // Có hạn: mạng treo giữa chừng thì trước đây nút In đứng "Đang xử lý..." mãi (0.0.24b). File lên cloud
    // tối đa ~4,5 MB (giới hạn Vercel) -> 90 giây đủ cho đường lên ~0,5 Mbps.
    const uploadFile = async (blobGoc, filename = `capture_${Date.now()}.png`, cachThu) => {
        try {
            const uploadBaseUrl = CLOUD_API_URL || API_URL;
            const blob = await vuaGioiHan(blobGoc);
            const res = await thuLai(() => {
                const formData = new FormData();
                formData.append('file', blob, filename);
                return axios.post(`${uploadBaseUrl}/api/upload-cloud`, formData, {
                    headers: { 'Content-Type': 'multipart/form-data' },
                    timeout: 90000,
                });
            }, cachThu);
            return { url: res.data.url, public_id: res.data.public_id };
        } catch (error) {
            const message = error.response?.data?.error || error.message || 'Không rõ lỗi upload';
            throw new Error(message);
        }
    };

    const sendToPrinter = async (blob, copies = 1, printOptions = {}) => {
        const formData = new FormData();
        formData.append('file', blob, `TomatoPhotobooth_print_${Date.now()}.png`);
        formData.append('copies', String(Math.max(1, parseInt(copies, 10) || 1)));
        formData.append('print_mode', printOptions.printMode || 'grid_4x6');
        formData.append('cut_mode', printOptions.cutMode || 'none');
        if (printOptions.sessionId) formData.append('session_id', printOptions.sessionId);

        const res = await axios.post(`${API_URL}/api/print`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
            // Backend giờ XẾP HÀNG in nền và trả về NGAY (không chờ in xong) -> request nhanh; 30s là
            // dư để lưu file + xếp hàng. Lỗi in thật hiện ở panel nhân viên (job 'failed'), không chặn khách.
            timeout: 30000,
        });

        return res.data;
    };

    // Timeout/mất kết nối KHÔNG có nghĩa là in hỏng: backend tạo PrintJob rồi mới lưu file và xếp
    // hàng, nên khi axios huỷ ở 30s thì lệnh in THƯỜNG VẪN ĐANG CHẠY và sẽ ra giấy. Nếu coi là
    // thất bại, khách/nhân viên bấm In lại -> gửi lệnh thứ hai -> RA 2 TẤM, tốn giấy.
    // Hỏi lại backend xem đã có job mang session này chưa rồi mới kết luận.
    const wasPrintQueued = async (sessionId) => {
        if (!sessionId) return false;
        try {
            const res = await axios.get(`${API_URL}/api/print/jobs`, { params: { session_id: sessionId }, timeout: 8000 });
            // Job 'failed' (không thấy máy in...) = CHƯA in -> để khách in lại (backend cho phép).
            return (Array.isArray(res.data) ? res.data : []).some((j) => acceptedJob(j, sessionId));
        } catch {
            return false; // không hỏi được -> coi như chưa in, để khách còn cơ hội in lại
        }
    };

    const canvasToBlob = (canvas, type = 'image/png', quality) => new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), type, quality);
    });

    const drawImageContain = (ctx, imgCanvas, x, y, w, h) => {
        const sourceRatio = imgCanvas.width / imgCanvas.height;
        const targetRatio = w / h;
        let drawW = w;
        let drawH = h;
        let drawX = x;
        let drawY = y;

        if (sourceRatio > targetRatio) {
            drawH = w / sourceRatio;
            drawY = y + (h - drawH) / 2;
        } else {
            drawW = h * sourceRatio;
            drawX = x + (w - drawW) / 2;
        }

        ctx.drawImage(imgCanvas, drawX, drawY, drawW, drawH);
    };

    // scale: hệ số phóng so với cỡ in native 1200x1800 (300 DPI). Nguồn (baseCanvas) render ở
    // cùng hệ số nên mọi drawImage là 1:1 (không nội suy thừa); backend sẽ LANCZOS thu nhỏ về
    // đúng pixel máy in -> supersampling, nét hơn. Truyền scale=1 giữ nguyên hành vi cũ.
    const buildPrintCanvas = (sourceCanvas, printMode = 'grid_4x6', scale = 1) => {
        const S = scale;
        const canvas = document.createElement('canvas');
        canvas.width = 1200 * S;
        canvas.height = 1800 * S;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        if (printMode === 'double_strip') {
            // Strip gốc là 600x1800 (tỉ lệ 1:3), đúng bằng mỗi nửa của giấy 4x6 (600x1800).
            // Vẽ tràn lề để GIỮ NGUYÊN tỉ lệ 1:3 và bỏ viền trắng thừa.
            ctx.drawImage(sourceCanvas, 0, 0, 600 * S, 1800 * S);
            ctx.drawImage(sourceCanvas, 600 * S, 0, 600 * S, 1800 * S);
            return { canvas, cutMode: '2x6' };
        }

        if (printMode === 'single_strip') {
            // Căn giữa 1 strip 600x1800 trên giấy 1200x1800, giữ nguyên tỉ lệ 1:3.
            ctx.drawImage(sourceCanvas, 300 * S, 0, 600 * S, 1800 * S);
            return { canvas, cutMode: 'none' };
        }

        if (printMode === 'double_strip_horizontal') {
            // Strip ngang gốc 1800x600 (6"x2", 3 ô). In 2 BẢN GIỐNG HỆT chồng dọc trên giấy 4x6
            // NẰM NGANG (1800x1200). Backend xoay 90° cho khớp giấy -> đường chia ngang giữa 2
            // strip thành đường dọc chính giữa tờ, đúng vị trí dao 2-inch cắt -> ra 2 strip y hệt.
            canvas.width = 1800 * S;
            canvas.height = 1200 * S;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(sourceCanvas, 0, 0, 1800 * S, 600 * S);
            ctx.drawImage(sourceCanvas, 0, 600 * S, 1800 * S, 600 * S);
            return { canvas, cutMode: '2x6' };
        }

        // grid_4x6: khớp hướng giấy theo hướng ảnh ghép. Layout ngang (vd Layout 5)
        // phải in landscape lấp đầy 4x6, không letterbox vào khung dọc -> hết viền trắng to.
        // (Backend tự xoay 90° cho khớp hướng giấy của máy in.)
        if (sourceCanvas.width > sourceCanvas.height) {
            canvas.width = 1800 * S;
            canvas.height = 1200 * S;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
        }
        drawImageContain(ctx, sourceCanvas, 0, 0, canvas.width, canvas.height);
        return { canvas, cutMode: 'none' };
    };

    // Chỉnh màu in ĐÃ chuyển sang backend (áp lúc gửi máy in, đọc config mới nhất mỗi lần) ->
    // in lại cũng theo slider hiện tại. Frontend không còn nung màu vào file in nữa.

    // tuDong: hết giờ, không có ai bấm. khongKhung: in nền trắng theo lưới bố cục (khung không tải được).
    const handlePrint = async ({ tuDong = false, khongKhung = false } = {}) => {
        // Đang áp filter / tải cấu hình khung -> ảnh in thiếu hiệu ứng hoặc lệch ô (0.0.24).
        if (isUploading || isFiltering || dangTaiKhung) return;
        setIsUploading(true);
        const khungIn = khongKhung ? KHUNG_TRON : selectedFrame;
        const oCuaKhung = () => (khongKhung ? { boxes: [] } : (frameConfigRef.current || frameConfig));
        // Đo (doMuot): bấm In -> có ảnh in ('ghep'), gửi máy in ('gui_in'), tới ngay trước khi lưu lượt ('den_qr').
        const batDauIn = performance.now();

        try {
            // 1. Generate Session ID (UUID v4) frontend-side for QR Code.
            // Không dùng Math.random (dễ TRÙNG -> UUID đụng nhau -> IntegrityError 500 khi
            // tạo Session sau khi đã thu tiền). Fallback dùng crypto.getRandomValues.
            const genUuid = () => {
                if (window.crypto && typeof window.crypto.randomUUID === 'function') {
                    return window.crypto.randomUUID();
                }
                const b = new Uint8Array(16);
                window.crypto.getRandomValues(b);
                b[6] = (b[6] & 0x0f) | 0x40; // version 4
                b[8] = (b[8] & 0x3f) | 0x80; // variant
                const h = Array.from(b, (x) => x.toString(16).padStart(2, '0'));
                return `${h[0]}${h[1]}${h[2]}${h[3]}-${h[4]}${h[5]}-${h[6]}${h[7]}-${h[8]}${h[9]}-${h[10]}${h[11]}${h[12]}${h[13]}${h[14]}${h[15]}`;
            };
            // Dùng lại sessionId đã in ra QR (nếu đây là lần vào lại/retry sau khi in xong) -> QR trên
            // tấm ảnh đã in vẫn trỏ đúng album; lần in đầu sinh UUID mới. Lưu ở sessionData để SỐNG
            // QUA việc quay lại Review rồi vào lại Edit (ref của component sẽ mất khi Edit remount).
            // Chưa in được (lỗi / timeout chưa rõ) mà bấm In lại -> DÙNG LẠI mã của lần thử trước: backend thấy
            // mã này đã có job chưa lỗi thì không in tấm thứ hai (0.0.24). Trước đây mỗi lần bấm một mã mới ->
            // request cũ còn chạy ngầm + request mới = 2 tấm. Mã giữ trong sessionData (không phải ref của màn
            // này) để sống qua Quay lại / Chụp lại rồi vào lại; lượt khách mới (resetSession tải lại trang) mới
            // có mã mới.
            let maLanIn = sessionData.printAttemptId || sessionData.luotThanhToan;
            if (!maLanIn) {
                maLanIn = genUuid();
                updateSessionData('printAttemptId', maLanIn);
            }
            const sessionId = sessionData.printedSessionId || maLanIn;
            const albumBaseUrl = CLOUD_API_URL || window.location.origin;
            const downloadUrl = `${albumBaseUrl}/album/${sessionId}`;

            // 2. Setup Canvas
            // RENDER_SCALE: render composite ở ĐỘ PHÂN GIẢI CAO hơn cỡ in native (1200x1800 = 300
            // DPI của máy DNP). Gửi bản phóng xuống backend -> backend LANCZOS thu nhỏ (supersampling)
            // về đúng pixel máy in -> nét & mịn hơn, bù độ mềm cố hữu của máy dye-sub. Ảnh album QR
            // dùng chung baseCanvas này nên nét cao theo. Đổi 1 chỗ, áp cho cả in lẫn album.
            // 1.5 = cân bằng chất lượng/RAM cho máy yếu (i3, 8GB, GPU tích hợp). Máy mạnh (16GB+)
            // có thể nâng lên 2 để nét tối đa; >2 gần như không cải thiện thêm mà tốn RAM.
            const RENDER_SCALE = 1.5;
            const baseCanvas = document.createElement('canvas');
            const TARGET_HEIGHT = 1800 * RENDER_SCALE;
            const isStrip = layout.type === 'strip';
            const isStripHorizontal = layout.type === 'strip_horizontal';
            const isHorizontal = layout.type && layout.type.includes('horizontal');
            if (isStripHorizontal) {
                // 1 strip NGANG = 6"x2" -> 1800x600 (3 ô hàng ngang). Sẽ in 2 bản chồng nhau
                // ở buildPrintCanvas -> cắt ngang ra 2 strip GIỐNG HỆT.
                baseCanvas.width = 1800 * RENDER_SCALE;
                baseCanvas.height = 600 * RENDER_SCALE;
            } else {
                const ratio = isStrip ? 1 / 3 : (isHorizontal ? 3 / 2 : 2 / 3);
                baseCanvas.height = TARGET_HEIGHT;
                baseCanvas.width = TARGET_HEIGHT * ratio;
            }

            const baseCtx = baseCanvas.getContext('2d');
            // Ảnh R100 rất lớn (6000x4000) bị thu nhỏ ~10x vào ô -> BẮT BUỘC dùng nội suy chất
            // lượng cao, nếu không trình duyệt mặc định 'low' (bilinear 1 bước) gây răng cưa/rỗ
            // pixel ("vỡ nét") dính vào cả ảnh QR album lẫn ảnh in (đều lấy từ baseCanvas này).
            baseCtx.imageSmoothingEnabled = true;
            baseCtx.imageSmoothingQuality = 'high';

            // 3. Background
            if (khungIn.color && !khungIn.url && !khungIn.image) {
                baseCtx.fillStyle = khungIn.color;
                baseCtx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
            } else {
                baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
            }

            // Helper to load image securely
            const imageCache = new Map();
            const cachedLoadImage = (src) => {
                if (!imageCache.has(src)) imageCache.set(src, printImage(src));
                return imageCache.get(src);
            };

            const photosToDraw = filteredPhotos.length > 0 ? filteredPhotos : photos;
            // Ô trống (hết giờ chụp khi chưa đủ tấm -> Chọn ảnh tự điền vẫn thiếu) lấy lại ảnh đã có theo vòng: khách đã
            // trả tiền thì phải ra ảnh. Chỉ dừng khi không có tấm nào.
            const anhCo = photosToDraw.filter(Boolean);
            if (!anhCo.length) throw new Error('Không có ảnh để in.');
            const anhCuaO = (idx) => photosToDraw[idx] || anhCo[idx % anhCo.length];
            const frame = khongKhung ? khungIn : selectedFrameRef.current;
            if (frame?.url && frame.layout && frame.name && !coO(frameConfigRef.current)) {
                throw new Error('Chưa tải được vị trí các ô ảnh. Hãy chọn lại khung.');
            }
            const preloadSources = new Set(photosToDraw.filter(Boolean));
            if (khungIn.url || khungIn.image) preloadSources.add(khungIn.url || khungIn.image);
            await Promise.all(Array.from(preloadSources).map(cachedLoadImage));

            const drawComposite = async (targetCanvas, targetCtx) => {
                // Đọc config ô MỚI NHẤT từ ref (không dùng biến state đóng băng trong closure) ->
                // in đúng ô kể cả khi hết giờ tự in ngay sau khi frame vừa áp xong.
                const fc = oCuaKhung();
                // 4. Draw Photos (Custom vs Grid)
                if (fc && fc.boxes && fc.boxes.length > 0) {
                    let implicitPhotoIndex = 0;
                    for (const box of fc.boxes) {
                        if (box.type === 'qr') continue; // Handled by manual overlay

                        const targetIdx = box.photoIndex !== undefined ? box.photoIndex : (implicitPhotoIndex % photosToDraw.length);
                        if (box.photoIndex === undefined) implicitPhotoIndex++;

                        const photoSrc = anhCuaO(targetIdx);
                        const position = photoPositions[targetIdx] || { x: 0.5, y: 0.5 }; // Get position per photo

                        const img = await cachedLoadImage(photoSrc);
                        if (img) {
                            const x = (box.x / 100) * targetCanvas.width;
                            const y = (box.y / 100) * targetCanvas.height;
                            const w = (box.width / 100) * targetCanvas.width;
                            const h = (box.height / 100) * targetCanvas.height;

                            targetCtx.save();
                            if (box.rotation) {
                                // Rotate around center of box
                                targetCtx.translate(x + w / 2, y + h / 2);
                                targetCtx.rotate((box.rotation * Math.PI) / 180);
                                targetCtx.translate(-(x + w / 2), -(y + h / 2));
                            }

                            if (fc.borderRadius > 0) {
                                targetCtx.beginPath();
                                targetCtx.rect(x, y, w, h); // Clip in rotated space
                                targetCtx.clip();
                            }

                            if (box.innerRotation) {
                                targetCtx.save();
                                targetCtx.translate(x + w / 2, y + h / 2);
                                targetCtx.rotate((box.innerRotation * Math.PI) / 180);

                                let drawW = w;
                                let drawH = h;
                                const isRt = box.innerRotation === 90 || box.innerRotation === -90 || box.innerRotation === 270 || box.innerRotation === -270;
                                if (isRt) {
                                    drawW = h;
                                    drawH = w;
                                }

                                drawImageCover(targetCtx, img, -drawW / 2, -drawH / 2, drawW, drawH, position.x, position.y);
                                targetCtx.restore();
                            } else {
                                drawImageCover(targetCtx, img, x, y, w, h, position.x, position.y);
                            }

                            targetCtx.restore();
                        }
                    }
                } else {
                    // Default Grid
                    const cols = layout.cols || 1;
                    const rows = layout.rows || 1;
                    const padding = 48;
                    const gap = 36;
                    const totalGapW = (cols - 1) * gap;
                    const cellW = (targetCanvas.width - (padding * 2) - totalGapW) / cols;
                    const totalGapH = (rows - 1) * gap;
                    const cellH = (targetCanvas.height - (padding * 2) - totalGapH) / rows;

                    for (let i = 0; i < (cols * rows); i++) {
                        const mappedIndex = i % (photosToDraw.length || 1);
                        const img = await cachedLoadImage(anhCuaO(mappedIndex));
                        const position = photoPositions[mappedIndex] || { x: 0.5, y: 0.5 };

                        if (img) {
                            const col = i % cols;
                            const row = Math.floor(i / cols);
                            const x = padding + col * (cellW + gap);
                            const y = padding + row * (cellH + gap);
                            drawImageCover(targetCtx, img, x, y, cellW, cellH, position.x, position.y);
                        }
                    }
                }

                // 5. Draw Frame Overlay
                if (khungIn.url || khungIn.image) {
                    const frameImg = await cachedLoadImage(khungIn.url || khungIn.image);
                    if (frameImg) targetCtx.drawImage(frameImg, 0, 0, targetCanvas.width, targetCanvas.height);
                }

                // 6. Draw Stickers (dán lên ảnh khung — bake vào cả ảnh in lẫn ảnh album)
                for (const st of stickers) {
                    const stImg = await cachedLoadImage(st.url);
                    if (!stImg) continue;
                    const w = (st.size / 100) * targetCanvas.width;
                    const h = w * st.ratio;
                    targetCtx.save();
                    targetCtx.translate((st.x / 100) * targetCanvas.width, (st.y / 100) * targetCanvas.height);
                    targetCtx.rotate((st.rot * Math.PI) / 180);
                    targetCtx.drawImage(stImg, -w / 2, -h / 2, w, h);
                    targetCtx.restore();
                }
            };

            // Draw photos + frame (clean version, no QR/date)
            await drawComposite(baseCanvas, baseCtx);

            // Ảnh album QR = bản composite SẠCH (chưa QR/date). baseCanvas đã render ở độ phân
            // giải cao (RENDER_SCALE) nên album nét cao theo. TÔ NỀN TRẮNG trước rồi vẽ baseCanvas
            // lên: với frame ảnh PNG, nền baseCanvas trong suốt -> xuất JPEG sẽ thành ĐEN nếu không
            // tô trắng. Tô trắng cho khớp bản in (buildPrintCanvas cũng nền trắng).
            const cleanCanvas = document.createElement('canvas');
            cleanCanvas.width = baseCanvas.width;
            cleanCanvas.height = baseCanvas.height;
            const cleanCtx = cleanCanvas.getContext('2d');
            cleanCtx.imageSmoothingEnabled = true;
            cleanCtx.imageSmoothingQuality = 'high';
            cleanCtx.fillStyle = '#ffffff';
            cleanCtx.fillRect(0, 0, cleanCanvas.width, cleanCanvas.height);
            cleanCtx.drawImage(baseCanvas, 0, 0);

            // Now draw QR and Date on baseCanvas for print only
            const drawQrAndDate = (targetCanvas, targetCtx) => {
                // Draw QR Code
                // (QR is async, handle separately below)

                // Draw Date
                if (dateSettings.show) {
                    const today = new Date();
                    const dateStr = `${String(today.getDate()).padStart(2, '0')} . ${String(today.getMonth() + 1).padStart(2, '0')} . ${today.getFullYear()}`;
                    const fontSize = (dateSettings.fontSize / 1000) * targetCanvas.height;
                    const x = (dateSettings.x / 100) * targetCanvas.width;
                    const y = (dateSettings.y / 100) * targetCanvas.height;

                    targetCtx.save();
                    targetCtx.font = `bold ${fontSize}px Arial, sans-serif`;
                    targetCtx.fillStyle = dateSettings.color;
                    targetCtx.textAlign = 'center';
                    targetCtx.textBaseline = 'middle';
                    targetCtx.fillText(dateStr, x, y);
                    targetCtx.restore();
                }
            };

            // Draw QR on baseCanvas for print
            if (qrSettings.show) {
                const qrW = (qrSettings.size / 100) * baseCanvas.width;
                const qrX = (qrSettings.x / 100) * baseCanvas.width - (qrW / 2);
                const qrY = (qrSettings.y / 100) * baseCanvas.height - (qrW / 2);

                try {
                    const qrCode = new QRCodeStyling({
                        width: 1000,
                        height: 1000,
                        data: downloadUrl,
                        margin: 25,
                        qrOptions: { errorCorrectionLevel: 'L' },
                        dotsOptions: { color: "#000000", type: "square" },
                        cornersSquareOptions: { type: "extra-rounded", color: "#000000" },
                        cornersDotOptions: { type: "dot", color: "#000000" },
                        backgroundOptions: { color: "#ffffff" }
                    });
                    const buffer = await withDeadline(qrCode.getRawData("png"), 'Tạo QR');
                    const qrDataUrl = URL.createObjectURL(buffer);
                    try {
                        const qrImg = await cachedLoadImage(qrDataUrl);
                        baseCtx.drawImage(qrImg, qrX, qrY, qrW, qrW);
                    } finally {
                        URL.revokeObjectURL(qrDataUrl);
                    }
                } catch (cause) {
                    // Không có QR trên tờ in vẫn hơn không có ảnh: khách đã trả tiền, QR vẫn hiện ở màn Kết quả để quét.
                    console.error('[Edit] Tao QR cho anh in loi, in khong QR:', cause);
                    ghiLoi('qr_in_loi', cause?.message || 'Không tạo được QR trên ảnh in');
                }
            }

            // Draw date on baseCanvas for print
            drawQrAndDate(baseCanvas, baseCtx);

            const printMode = layout.printMode || (layout.type === 'strip' ? 'double_strip' : 'grid_4x6');
            const printOutput = buildPrintCanvas(baseCanvas, printMode, RENDER_SCALE);
            const printCanvas = printOutput.canvas;
            const cutMode = printOutput.cutMode;
            const compositeCanvas = cleanCanvas;
            // Màu in giờ được áp ở BACKEND lúc gửi máy in (đọc config mới nhất mỗi lần) -> in
            // lại cũng theo slider hiện tại, màu KHÔNG bị đóng băng vào file. Ở đây gửi ảnh in
            // GIỮ MÀU GỐC.
            const printBlob = await withDeadline(canvasToBlob(printCanvas, 'image/png'), 'Xuất ảnh in');
            if (!printBlob?.size) throw new Error('Ảnh in rỗng.');
            ghiThoiGian('ghep', performance.now() - batDauIn);

            // === IN TRƯỚC, UPLOAD CLOUD SAU ===
            // Gửi lệnh in NGAY khi có ảnh in, KHÔNG chờ upload composite/ảnh gốc/tạo session
            // (các bước cloud có thể vài giây) -> máy in bắt đầu in liền, khách không phải đợi.
            const selectedPrintQuantity = Math.max(1, parseInt(sessionData.printQuantity, 10) || 1);
            const printerCopies = (printMode === 'double_strip' || printMode === 'double_strip_horizontal')
                ? Math.max(1, Math.ceil(selectedPrintQuantity / 2))
                : selectedPrintQuantity;
            // Chỉ GỬI LỆNH IN nếu phiên này CHƯA in thành công. Nếu đây là retry (đã in xong nhưng
            // upload/tạo session lỗi) -> BỎ QUA in để KHÔNG ra tấm thứ 2, chỉ thử lại phần cloud.
            let printOk = true;
            if (!sessionData.printedSessionId) {
                try {
                    const xongGuiIn = batDauDo('gui_in');
                    const printResult = await sendToPrinter(printBlob, printerCopies, { printMode, cutMode, sessionId });
                    requireJob(printResult?.job, sessionId);
                    xongGuiIn();
                    console.log('Print job queued:', printResult);
                    // Đánh dấu ĐÃ IN cho phiên này (sống qua remount Edit, chỉ reset khi reload) -> mọi
                    // lần In sau KHÔNG ra tấm thứ 2; giữ luôn sessionId để QR đã in khớp album tạo sau.
                    updateSessionData('printedSessionId', sessionId);
                } catch (printError) {
                    // Không có response (timeout / rớt kết nối) -> lệnh in có thể ĐÃ được nhận và
                    // đang chạy. Xác minh trước khi báo lỗi, tránh in ra tấm thứ hai khi bấm In lại.
                    const noResponse = !printError.response && !printError.unconfirmed;
                    if (noResponse && await wasPrintQueued(sessionId)) {
                        console.warn('Print request timed out but job IS queued -> coi nhu da in:', sessionId);
                        updateSessionData('printedSessionId', sessionId);
                    } else {
                        printOk = false;
                        const data = printError.response?.data;
                        const available = data?.available_printers?.length
                            ? ` Máy in hiện có: ${data.available_printers.join(', ')}.`
                            : '';
                        const message = data?.error || printError.message || 'Không thể gửi ảnh sang máy in.';
                        ghiLoi('in_loi', message);
                        setErrorDialog({ show: true, title: 'Không thể in ảnh', message: `${message}${available}` });
                    }
                }
            }
            // IN LỖI -> DỪNG: KHÔNG tạo session / KHÔNG sang Result. Trước đây catch không return nên
            // vẫn nextStep() -> Edit unmount -> dialog lỗi biến mất -> khách ĐÃ TRẢ TIỀN bị đẩy sang màn
            // QR mà không có ảnh in, không ai biết lỗi. Giờ mở khoá nút để nhân viên sửa máy in rồi In lại.
            if (!printOk) {
                setIsUploading(false);
                return;
            }

            // 8. Upload & Create Session (chạy SAU khi đã gửi lệnh in)
            compositeCanvas.toBlob(async (blob) => {
                if (!blob || !printBlob) {
                    // Đã in nhưng không xuất được ảnh album (thiếu bộ nhớ...): trước đây chỉ mở khoá nút, màn
                    // đứng yên (nút Quay lại đã ẩn vì đã in). Cho lối ra giống lỗi lưu cloud.
                    ghiLoi('luu_loi', 'Không xuất được ảnh album');
                    setErrorDialog({
                        show: true,
                        title: 'Không thể lưu ảnh',
                        message: 'Ảnh đã in xong nhưng chưa tạo được ảnh cho album online.\nBấm Thử lại, hoặc Kết thúc để về trang chủ.',
                        daIn: true,
                    });
                    setIsUploading(false);
                    return;
                }
                try {
                    // Session phải được tạo ở cùng nơi mà QR album và trang doanh thu đọc
                    // (CLOUD_API_URL). Nếu chỉ lưu local thì quét QR / xem doanh thu sẽ không thấy.
                    const sessionBaseUrl = CLOUD_API_URL || API_URL;
                    const metaData = {
                        device_id: getDeviceId(),
                        frame_url: khungIn.url || khungIn.image,
                        frame_config: khongKhung ? { boxes: [] } : frameConfig,
                        photo_positions: photoPositions,
                        print_mode: printMode,
                        cut_mode: cutMode,
                        print_quantity: selectedPrintQuantity,
                        printer_copies: printerCopies,
                        // Số tiền mặt máy ĐẾM ĐƯỢC cho phiên này. Gửi lên cloud để đối chiếu với giá
                        // gói: nhận 100.000 cho gói 90.000 = máy đếm trùng tờ tiền (sự cố 2026-09-22),
                        // nhìn trang Doanh thu là biết, không phải ra booth xem lịch sử tiền mặt.
                        cash_inserted: sessionData.cashInserted || 0,
                        // Vết byte máy đọc tiền: [ms, mã, hành động] (xem BillValidatorService._ghi_vet).
                        cash_trace: sessionData.cashTrace || undefined,
                        payment_code: sessionData.paymentCode || null,
                        payment_code_value: sessionData.paymentCodeValue || null,
                        payment_code_applied: sessionData.paymentCodeApplied || null,
                        sepay_order_code: sessionData.sepayOrderCode || null,
                        // Lượt trả bằng 2 đơn QR trở lên (hiếm, 0.0.23) -> cloud ghép đủ các đơn vào lượt này.
                        sepay_order_codes: sessionData.sepayOrderCodes || undefined,
                        // Tiền chuyển khoản thực nhận (0.0.23) — lớn hơn phần còn thiếu = khách trả thừa.
                        qr_paid: sessionData.qrPaid || undefined,
                        // Khách trả THỪA (máy không thối / chuyển khoản dư) -> trang Doanh thu đối soát két, hoàn tiền.
                        tien_thua: sessionData.tienThua || undefined,
                    };
                    // Sự kiện (miễn phí) KHÔNG thu tiền -> ghi amount=0, method='event' để KHÔNG bị
                    // tính thành doanh thu tiền mặt ảo. Trả phí -> theo phương thức/giá thực.
                    // Dựa vào việc lượt này ĐÃ TRẢ (bước Thanh toán xong), không dựa chế độ đang bật:
                    // cloud đổi Event/Payment giữa lượt (nhịp tim 60 s) từng làm khách sự kiện thành
                    // doanh thu ảo, hoặc khách đã trả thành 0đ.
                    const phuongThucLuot = sessionData.paymentStatus === 'completed' ? (sessionData.paymentMethod || 'cash') : 'event';
                    const tienLuot = sessionData.paymentStatus === 'completed' ? (sessionData.printPrice || 60000) : 0;
                    // Ảnh ĐÃ in: cất bản ghi doanh thu (không ảnh) TRƯỚC khi tải ảnh album. Tải / lưu hỏng mà nhân viên
                    // bấm Kết thúc thì lần mở app sau vẫn gửi bù (utils/khoDoanhThu).
                    catLuotCho(sessionId, {
                        layout_id: layout.id || 'strip_4',
                        payment_method: phuongThucLuot,
                        amount: tienLuot,
                        meta_data: { ...metaData, gui_bu: true },
                    });
                    // Khách đang đứng chờ QR: chỉ thử lại khi lỗi nhanh (mạng chớp).
                    const compositeData = await uploadFile(blob, undefined, { cho: [1500], hanMs: 20000 });
                    const compositeUrl = compositeData.url;
                    const compositePublicId = compositeData.public_id;
                    ghiThoiGian('den_qr', performance.now() - batDauIn);
                    metaData.do_muot = chotDoMuot();
                    const buildSessionPayload = (photosArr) => ({
                        layout_id: layout.id || 'strip_4',
                        composite_url: compositeUrl,
                        composite_public_id: compositePublicId,
                        photos: photosArr,
                        payment_method: phuongThucLuot,
                        amount: tienLuot,
                        session_id: sessionId, // Gửi UUID frontend xuống backend để lưu
                        meta_data: metaData,
                    });

                    // 1) Tạo session NGAY với ảnh ghép (composite) -> album có ảnh để quét QR LIỀN,
                    //    KHÔNG phải chờ upload ảnh gốc + video motion (webm nặng) ở nền.
                    const batDauLuu = performance.now();
                    await axios.post(`${sessionBaseUrl}/api/sessions`, buildSessionPayload([]), { timeout: 20000 });
                    xoaLuotCho(sessionId); // đã có bản ghi trên cloud
                    const luuMs = Math.round(performance.now() - batDauLuu);
                    daGuiDoMuot();

                    updateSessionData('finalImage', compositeUrl);
                    // Giữ NGUYÊN sessionId do FE tạo (đã vẽ vào QR + dùng cho PrintJob local).
                    updateSessionData('sessionId', sessionId);

                    // Gắn mã thanh toán (nếu có) với phiên này -> admin biết "mã dùng cho lượt nào".
                    // Best-effort: lỗi mạng không được chặn luồng in/QR.
                    if (sessionData.paymentCodeId) {
                        axios.post(`${sessionBaseUrl}/api/codes`, {
                            action: 'set-session',
                            id: sessionData.paymentCodeId,
                            session_id: sessionId,
                        }).catch((err) => console.warn('Gắn mã với phiên thất bại:', err));
                    }

                    nextStep(); // -> Result hiện QR ngay, không chờ video

                    // 2) Upload ảnh gốc + video motion Ở NỀN rồi cập nhật lại session (upsert cùng
                    //    uuid) -> album bổ sung ảnh lẻ + motion khi tải xong. KHÔNG chặn QR.
                    //    Đăng ký promise để resetSession chờ nó xong trước khi reload (không mất ảnh).
                    const rawSource = sessionData.photos || [];
                    const batDauNen = performance.now();
                    // Kết quả từng ô, điền dần. Tải không lên thì để TRỐNG (giữ chỗ của ô): trước 0.0.46 ghi địa chỉ blob: của máy
                    // booth -> điện thoại khách thấy ảnh vỡ, "Lưu tất cả" và video trong khung hỏng theo.
                    const daTai = photos.map(() => ({ url: null, video_url: null, public_id: null, video_public_id: null, type: 'raw' }));
                    const taiAnhLe = async (photoUrl, index) => {
                        if (!photoUrl) return;
                        try {
                            if (photoUrl.includes('res.cloudinary.com')) { daTai[index].url = photoUrl; return; } // đã nằm trên cloud
                            const b = await (await fetch(photoUrl)).blob();
                            const { url, public_id } = await uploadFile(b, `raw_${index}_${Date.now()}.jpg`);
                            Object.assign(daTai[index], { url, public_id });
                        } catch (e) {
                            console.error(`Tải ảnh lẻ ô ${index} không được:`, e);
                        }
                    };
                    const taiVideo = async (_photoUrl, index) => {
                        const videoUrl = rawSource[index]?.videoUrl;
                        if (typeof videoUrl !== 'string' || !videoUrl.startsWith('blob:')) return;
                        try {
                            const b = await (await fetch(videoUrl)).blob();
                            const { url, public_id } = await uploadFile(b, `motion_${index}_${Date.now()}.webm`);
                            Object.assign(daTai[index], { video_url: url, video_public_id: public_id });
                        } catch (e) {
                            console.error(`Tải video ô ${index} không được:`, e);
                        }
                    };
                    const guiAnhLe = (timeout) => axios.post(
                        `${sessionBaseUrl}/api/sessions`,
                        buildSessionPayload(daTai.some((x) => x.url || x.video_url) ? daTai : []),
                        { timeout },
                    );
                    // Hết ảnh rồi mới tới video: mạng chậm mà bị cắt giữa chừng thì ít ra khách có đủ ảnh.
                    const bgUpload = mapWithConcurrency(photos, 2, taiAnhLe)
                        .then(() => mapWithConcurrency(photos, 2, taiVideo))
                        .then(() => {
                            // Lần gửi 2: cloud chỉ nhận thêm do_muot.them (thời gian lưu lượt + tải nền), không đổi meta khác.
                            metaData.do_muot = { ...metaData.do_muot, them: { luu_ms: luuMs, tai_nen_ms: Math.round(performance.now() - batDauNen) } };
                            return thuLai(() => guiAnhLe(30000));
                        })
                        // false = ảnh đã lên cloud mà chưa gắn được vào album: resetSession gửi lại một lần trước khi tải lại trang.
                        .then(() => true, (bgErr) => { console.error('Cập nhật ảnh gốc/video ở nền thất bại:', bgErr); return false; });
                    // Về trang chủ mà tải chưa xong (quá CHO_TAI_NEN_MS): gửi ngay phần đã tải được rồi mới tải lại trang. Trước đây
                    // cả lượt chỉ gửi một lần lúc xong hết -> bị cắt là album mất luôn các ảnh đã tải lên.
                    setPendingMediaUpload(bgUpload, () => (daTai.some((x) => x.url || x.video_url) ? guiAnhLe(8000) : null));
                } catch (err) {
                    console.error("Upload process failed:", err);
                    ghiLoi('luu_loi', err?.message);
                    // Ảnh ĐÃ in (lệnh in đi trước phần cloud). Cho hai lối ra: lưu lại (không in thêm) hoặc kết
                    // thúc lượt. Trước 0.0.24 chỉ có "Đã hiểu" -> booth đứng mãi ở màn này, còn Quay lại ->
                    // Chụp lại thì được in thêm một tấm miễn phí.
                    setErrorDialog({
                        show: true,
                        title: 'Không thể lưu ảnh',
                        message: 'Ảnh đã in xong nhưng chưa lưu được lên album online.\nBấm Thử lại, hoặc Kết thúc để về trang chủ.',
                        daIn: true,
                    });
                } finally {
                    setIsUploading(false);
                }
            }, 'image/jpeg', 0.95); // JPEG 95%: ảnh album 2400x3600 vẫn nhẹ hơn PNG cũ -> QR hiện nhanh

        } catch (error) {
            console.error("Print logic failed:", error);
            ghiLoi('ghep_loi', error?.message);
            // Không ai ở đó để chọn lại khung: in không khung còn hơn không có ảnh. Lỗi có thể chỉ là một ảnh tải chậm nên thử lại
            // đúng khung này một lần trước đã.
            if (tuDong && !khongKhung && khungIn.url && !sessionData.printedSessionId) {
                const boKhung = daThuLaiGhepRef.current;
                daThuLaiGhepRef.current = true;
                setIsUploading(false);
                setTimeout(() => handlePrintRef.current({ tuDong: true, khongKhung: boKhung }), boKhung ? 300 : 3000);
                return;
            }
            setErrorDialog({ show: true, title: 'Không thể hoàn tất ảnh', message: error.message });
            setIsUploading(false);
        }
    };

    // Hẹn giờ / effect gọi qua ref để luôn chạy bản mới nhất (khung, ảnh, cờ của lần render gần nhất).
    const handlePrintRef = useRef(handlePrint);
    handlePrintRef.current = handlePrint;

    // --- RENDER HELPERS ---

    const renderPreviewBoxes = () => {
        if (!frameConfig || !frameConfig.boxes || frameConfig.boxes.length === 0) return null;

        let implicitPhotoIndex = 0;
        return frameConfig.boxes.map((box, i) => {
            if (box.type === 'qr') {
                return (
                    <div key={`box-${i}`}
                        className="absolute bg-white/50 border border-dashed border-gray-600 flex items-center justify-center pointer-events-none"
                        style={{
                            left: `${box.x}%`, top: `${box.y}%`, width: `${box.width}%`, height: `${box.height}%`,
                            transform: `rotate(${box.rotation}deg)`, borderRadius: `${frameConfig.borderRadius}px`, zIndex: 10
                        }}>
                        <span className="text-[10px] font-bold">QR PLACEHOLDER</span>
                    </div>
                );
            }

            const targetIdx = box.photoIndex !== undefined ? box.photoIndex : (implicitPhotoIndex % (filteredPhotos.length || photos.length || 1));
            if (box.photoIndex === undefined) implicitPhotoIndex++;
            const photo = filteredPhotos[targetIdx] || photos[targetIdx];

            return (
                <DraggablePhotoSlot
                    key={`box-${i}`}
                    photo={photo}
                    box={box}
                    index={targetIdx}
                    position={photoPositions[targetIdx] || { x: 0.5, y: 0.5 }}
                    onUpdatePosition={updatePhotoPosition}
                    frameConfig={frameConfig}
                />
            );
        });
    };

    return (
        <div
            className="flex flex-col h-full w-full p-6 bg-[#FFF8E7] relative bg-cover bg-center"
            style={{ backgroundImage: configs?.['bg_filter-adjustment'] ? `url('${configs['bg_filter-adjustment']}')` : 'none' }}
        >
            {/* Back Button — ẩn khi lượt đã in: Quay lại -> Chụp lại xoá dấu đã in -> in thêm tấm miễn phí. */}
            {!sessionData.printedSessionId && (
                <button
                    onClick={prevStep}
                    className="absolute top-6 left-6 flex items-center gap-2 px-6 py-3 bg-white rounded-full transition-none font-serif font-bold shadow-sm border border-[#D5B895]/20 z-20 active:scale-95"
                    style={{ color: primaryTextColor }}
                >
                    <ArrowLeft size={24} />
                    <span>Quay Lại</span>
                </button>
            )}

            <motion.h2
                initial={{ opacity: 0, y: -20 }}
                animate={{ opacity: 1, y: 0 }}
                className="text-5xl font-serif text-center mb-12 tracking-wider uppercase"
                style={{ color: primaryTextColor }}
            >
                Chọn Màu & Khung Ảnh
            </motion.h2>

            {/* Gợi ý: khách thường không biết có thể kéo ảnh trong ô để căn -> note nhỏ ngay dưới tiêu đề. */}
            <motion.p
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="-mt-9 mb-8 flex items-center justify-center gap-2 text-center text-xl font-serif font-semibold"
                style={{ color: primaryTextColor }}
            >
                <Move size={20} />
                Có thể kéo ảnh trong từng ô để căn chỉnh nha
            </motion.p>

            <div className="flex-1 flex gap-8 overflow-hidden px-4">
                {/* LEFT: Preview */}
                <div className="w-5/12 flex items-center justify-center p-8 bg-[#F6E6C9]/55 rounded-3xl ml-4" onPointerDown={() => setSelectedSticker(null)}>
                    <div ref={captureRef}
                        className="shadow-2xl relative transition-all duration-300"
                        style={{
                            // FIX SCALE:
                            // Vertical layouts (Strip/Grid 2:3) -> Limit by Height (height=100%, width=auto) to prevent vertical overflow
                            // Horizontal layouts (3:2) -> Limit by Width (width=100%, height=auto)
                            height: (layout.type === 'strip' || !layout.type?.includes('horizontal')) ? '100%' : 'auto',
                            width: (layout.type === 'strip' || !layout.type?.includes('horizontal')) ? 'auto' : '100%',
                            maxHeight: '100%', maxWidth: '100%',
                            backgroundColor: (selectedFrame.url || selectedFrame.image) ? 'transparent' : (selectedFrame.color || '#ffffff'),
                            aspectRatio: layout.type === 'strip' ? '1/3' : (layout.type === 'strip_horizontal' ? '3/1' : (layout.type?.includes('horizontal') ? '3/2' : '2/3')),
                        }}
                    >
                        {/* 1. Photos Layer */}
                        {frameConfig && frameConfig.boxes && frameConfig.boxes.length > 0 ? (
                            <div className="w-full h-full relative">
                                {renderPreviewBoxes()}
                            </div>
                        ) : (
                            <div className="w-full h-full grid p-4 gap-3"
                                style={{ gridTemplateColumns: `repeat(${layout.cols || 1}, 1fr)`, gridTemplateRows: `repeat(${layout.rows || 1}, 1fr)` }}>
                                {Array.from({ length: (layout.rows || 1) * (layout.cols || 1) }).map((_, i) => {
                                    const mappedIndex = i % (filteredPhotos.length || photos.length || 1);
                                    const photoSrc = filteredPhotos[mappedIndex] || photos[mappedIndex];
                                    if (!photoSrc) return <div key={i} className="w-full h-full overflow-hidden bg-gray-200" />;

                                    // For generic grid, calculate relative box
                                    const box = {
                                        x: 0, y: 0,
                                        width: 100, height: 100,
                                        rotation: 0
                                    };

                                    return (
                                        <div key={i} className="w-full h-full relative overflow-hidden bg-gray-200">
                                            <DraggablePhotoSlot
                                                photo={photoSrc}
                                                box={box}
                                                index={mappedIndex}
                                                position={photoPositions[mappedIndex] || { x: 0.5, y: 0.5 }}
                                                onUpdatePosition={updatePhotoPosition}
                                                frameConfig={{ borderRadius: 0 }}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* 2. Frame Overlay */}
                        {(selectedFrame.url || selectedFrame.image) && (
                            <div className="absolute inset-0 z-30 pointer-events-none">
                                <img src={selectedFrame.url || selectedFrame.image} className="w-full h-full object-fill" alt="Frame" onError={(e) => e.target.style.display = 'none'} />
                            </div>
                        )}

                        {/* 2b. Sticker Layer (khách kéo/phóng/xoay) */}
                        {stickers.map((s) => (
                            <div
                                key={s.id}
                                onPointerDown={(e) => startStickerDrag(e, s, 'move')}
                                className="absolute z-40 cursor-move touch-none"
                                style={{ left: `${s.x}%`, top: `${s.y}%`, width: `${s.size}%`, transform: `translate(-50%, -50%) rotate(${s.rot}deg)` }}
                            >
                                <img src={s.url} crossOrigin="anonymous" className="pointer-events-none block w-full select-none" draggable={false} alt="sticker" />
                                {selectedSticker === s.id && (
                                    <>
                                        <span className="pointer-events-none absolute inset-0 rounded ring-2 ring-[#e63946]/70" />
                                        <button
                                            type="button"
                                            onPointerDown={(e) => { e.stopPropagation(); removeSticker(s.id); }}
                                            className="absolute -left-3 -top-3 flex h-7 w-7 items-center justify-center rounded-full bg-red-500 text-white shadow"
                                        ><Trash2 size={13} /></button>
                                        <button
                                            type="button"
                                            onPointerDown={(e) => startStickerDrag(e, s, 'transform')}
                                            className="absolute -bottom-3 -right-3 flex h-7 w-7 items-center justify-center rounded-full bg-[#987351] text-white shadow touch-none"
                                        ><RotateCw size={13} /></button>
                                    </>
                                )}
                            </div>
                        ))}

                        {/* 3. Draggable Overlays */}
                        {isFiltering && (
                            <div className="absolute inset-0 z-50 bg-white/40 backdrop-blur-[2px] flex items-center justify-center transition-all duration-300">
                                <div className="p-4 bg-white/90 rounded-2xl shadow-lg flex flex-col items-center gap-3">
                                    <div className="w-8 h-8 rounded-full border-4 border-[#D5B895]/30 border-t-[#7B5E43] animate-spin" />
                                    <span className="text-xs font-serif font-bold text-[#7B5E43] uppercase tracking-wider">Đang áp dụng...</span>
                                </div>
                            </div>
                        )}

                        {qrSettings.show && (
                            <div className="absolute cursor-move z-50 ring-blue-400"
                                style={{
                                    left: `${qrSettings.x}%`, top: `${qrSettings.y}%`,
                                    width: `${qrSettings.size}%`, aspectRatio: '1/1',
                                    transform: 'translate(-50%, -50%)',
                                    touchAction: 'none'
                                }}
                                onMouseDown={(e) => handleDrag(e, 'qr')}
                                onTouchStart={(e) => handleDrag(e, 'qr')}
                            >
                                <img src={previewQrUrl || null} className="w-full h-full border-2 border-white bg-white" alt="QR" draggable={false} />
                            </div>
                        )}

                        {dateSettings.show && (
                            <div className="absolute cursor-move z-50 ring-blue-400 whitespace-nowrap select-none"
                                style={{
                                    left: `${dateSettings.x}%`, top: `${dateSettings.y}%`,
                                    transform: 'translate(-50%, -50%)',
                                    touchAction: 'none',
                                    fontSize: `${dateSettings.fontSize / 10}cqh`, // Fallback could be needed
                                    fontWeight: 'bold', fontFamily: 'Arial', color: dateSettings.color
                                }}
                                onMouseDown={(e) => handleDrag(e, 'date')}
                                onTouchStart={(e) => handleDrag(e, 'date')}
                            >
                                {(() => {
                                    const t = new Date();
                                    return `${String(t.getDate()).padStart(2, '0')} . ${String(t.getMonth() + 1).padStart(2, '0')} . ${t.getFullYear()}`;
                                })()}
                            </div>
                        )}
                    </div>
                </div>

                {/* RIGHT: Controls */}
                <div className="flex-1 flex flex-col justify-center gap-6 items-center pl-8">
                    {/* Filter List */}
                    <div className="bg-[#F6E6C9]/70 p-4 rounded-[2rem] w-full max-w-4xl shadow-sm flex flex-col gap-4">
                        <div className="grid grid-cols-7 gap-2">
                            {allFilters.map((filter) => (
                                <motion.div key={filter.id}
                                    onClick={() => !isFiltering && setSelectedFilter(filter)}
                                    className={`aspect-[4/5] rounded-xl flex flex-col items-center justify-center border-2 transition-all 
                                    ${isFiltering ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}
                                    ${selectedFilter.id === filter.id ? 'border-[#7B5E43] bg-[#FFF1D6]' : 'border-transparent bg-[#FFF4E3]/60'}`}>
                                    <span className="font-lora text-[#7B5E43] font-bold text-[0.6rem] uppercase text-center px-1">{filter.name}</span>
                                </motion.div>
                            ))}
                        </div>
                        {/* Options - Compact Side-by-Side Design */}
                        <div className="flex gap-3 pt-5 w-full border-t border-[#7B5E43]/20">

                            {/* QR Code Card — khi CHƯA thêm QR: card hổ phách + nhấp nháy để NHẮC khách
                                (đừng làm mờ như cũ). Khi đã thêm: về trạng thái nâu bình thường. */}
                            <div className={`flex-1 transition-all duration-300 rounded-xl border flex flex-col ${qrSettings.show ? 'bg-[#7B5E43]/5 border-[#7B5E43]/30' : 'bg-amber-50 border-amber-300 ring-1 ring-amber-200 animate-pulse'}`}>
                                <div className="flex items-center justify-between px-2.5 py-2 cursor-pointer" onClick={() => setQrSettings({ ...qrSettings, show: !qrSettings.show })}>
                                    <div className="flex items-center gap-1.5">
                                        <div className={`p-1 rounded-md transition-colors ${qrSettings.show ? 'bg-[#7B5E43] text-white' : 'bg-amber-400 text-white'}`}>
                                            <Monitor size={12} />
                                        </div>
                                        <span className={`font-bold text-[10px] ${qrSettings.show ? 'text-[#7B5E43]' : 'text-amber-600'}`}>MÃ QR</span>
                                        {!qrSettings.show && <span className="text-[8px] font-bold text-amber-500">• bấm để tải ảnh</span>}
                                    </div>
                                    <div className={`w-7 h-3.5 rounded-full relative transition-colors ${qrSettings.show ? 'bg-[#7B5E43]' : 'bg-gray-300'}`}>
                                        <div className={`absolute top-0.5 w-2.5 h-2.5 bg-white rounded-full transition-all shadow-sm`} style={{ left: qrSettings.show ? 'calc(100% - 2.5px - 10px)' : '2px' }} />
                                    </div>
                                </div>

                                <div className={`px-2.5 pb-2 transition-all duration-300 flex-1 flex flex-col justify-center ${!qrSettings.show ? 'pointer-events-none' : ''}`}>
                                    <div className="flex items-center gap-2 pt-1.5 border-t border-[#7B5E43]/10">
                                        <span className="text-[8px] font-bold text-[#7B5E43]/70 w-5">SIZE</span>
                                        <input
                                            type="range" min="5" max="30" value={qrSettings.size}
                                            onClick={(e) => e.stopPropagation()}
                                            onChange={(e) => setQrSettings({ ...qrSettings, size: Number(e.target.value) })}
                                            className="flex-1 h-0.5 bg-[#7B5E43]/20 rounded-lg appearance-none cursor-pointer accent-[#7B5E43]"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Date Stamp Card */}
                            <div className={`flex-1 transition-all duration-300 rounded-xl border flex flex-col ${dateSettings.show ? 'bg-[#7B5E43]/5 border-[#7B5E43]/30' : 'bg-white/40 border-transparent grayscale brightness-95 opacity-60'}`}>
                                <div className="flex items-center justify-between px-2.5 py-2 cursor-pointer" onClick={() => setDateSettings({ ...dateSettings, show: !dateSettings.show })}>
                                    <div className="flex items-center gap-1.5">
                                        <div className={`p-1 rounded-md transition-colors ${dateSettings.show ? 'bg-[#7B5E43] text-white' : 'bg-gray-400 text-white'}`}>
                                            <Edit2 size={12} />
                                        </div>
                                        <span className={`font-bold text-[10px] ${dateSettings.show ? 'text-[#7B5E43]' : 'text-gray-500'}`}>NGÀY</span>
                                    </div>
                                    <div className={`w-7 h-3.5 rounded-full relative transition-colors ${dateSettings.show ? 'bg-[#7B5E43]' : 'bg-gray-300'}`}>
                                        <div className={`absolute top-0.5 w-2.5 h-2.5 bg-white rounded-full transition-all shadow-sm`} style={{ left: dateSettings.show ? 'calc(100% - 2.5px - 10px)' : '2px' }} />
                                    </div>
                                </div>

                                <div className={`px-2.5 pb-2 transition-all duration-300 flex-1 flex flex-col justify-center gap-1.5 ${!dateSettings.show ? 'pointer-events-none' : ''}`}>
                                    <div className="flex items-center justify-between pt-1.5 border-t border-[#7B5E43]/10">
                                        <span className="text-[8px] font-bold text-[#7B5E43]/70">MÀU</span>
                                        <div className="flex gap-1">
                                            {['#000000', '#ffffff', '#7B5E43', '#e63946', '#457b9d', '#d4af37'].map(color => (
                                                <button
                                                    key={color}
                                                    onClick={(e) => { e.stopPropagation(); setDateSettings(p => ({ ...p, color })) }}
                                                    className={`w-3.5 h-3.5 rounded-full border border-gray-200 transition-transform ${dateSettings.color === color ? 'scale-110 ring-1 ring-[#7B5E43] ring-offset-1' : ''}`}
                                                    style={{ backgroundColor: color }}
                                                />
                                            ))}
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <span className="text-[8px] font-bold text-[#7B5E43]/70 w-5">SIZE</span>
                                        <input
                                            type="range" min="10" max="40" value={dateSettings.fontSize}
                                            onClick={(e) => e.stopPropagation()}
                                            onChange={(e) => setDateSettings({ ...dateSettings, fontSize: Number(e.target.value) })}
                                            className="flex-1 h-0.5 bg-[#7B5E43]/20 rounded-lg appearance-none cursor-pointer accent-[#7B5E43]"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Sticker palette — thẻ cùng phong cách với khối filter/QR phía trên */}
                    <div className="w-full max-w-4xl bg-[#F6E6C9]/70 p-4 rounded-[2rem] shadow-sm">
                        <div className="flex items-center gap-2 mb-3">
                            <div className="p-1 rounded-md bg-[#7B5E43] text-white">
                                <Sticker size={12} />
                            </div>
                            <span className="font-bold text-[10px] uppercase tracking-wide text-[#7B5E43]">Sticker</span>
                            <span className="text-[10px] text-[#7B5E43]/60">· chạm để thêm · kéo di chuyển · nắm góc để xoay / phóng to</span>
                            {stickerIcons.length > 0 && (
                                <span className="ml-auto rounded-full bg-[#7B5E43]/10 px-2 py-0.5 text-[10px] font-bold text-[#7B5E43]">{stickerIcons.length}</span>
                            )}
                        </div>
                        {stickerIcons.length === 0 ? (
                            <p className="text-[11px] text-gray-400 px-1 py-1">Chưa có sticker. Thêm ở Admin → Quản lý khung hình → Icons.</p>
                        ) : (
                            // 1 HÀNG + mũi tên ‹ › phân trang (giống chọn frame), nút vuông giữ nguyên.
                            <div className="flex items-center justify-center gap-2">
                                {totalStickerPages > 1 && (
                                    <button type="button" onClick={prevStickerPage} aria-label="Trang sticker trước" className={NUT_TRANG_STICKER}>
                                        <ChevronLeft size={30} strokeWidth={3} />
                                    </button>
                                )}
                                <div className="flex flex-1 justify-center gap-2.5">
                                    {displayedStickers.map((icon) => (
                                        <button
                                            key={icon.id}
                                            type="button"
                                            onClick={() => addSticker(icon)}
                                            title={icon.name}
                                            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-[#E7D3B7] bg-white p-1.5 shadow-sm transition-colors hover:border-[#7B5E43]/50 active:scale-95"
                                        >
                                            <img src={icon.url} alt={icon.name} className="max-h-full max-w-full object-contain" />
                                        </button>
                                    ))}
                                </div>
                                {totalStickerPages > 1 && (
                                    <button type="button" onClick={nextStickerPage} aria-label="Trang sticker sau" className={NUT_TRANG_STICKER}>
                                        <ChevronRight size={30} strokeWidth={3} />
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Frame Selector */}
                    <div
                        className="flex items-center justify-center w-full gap-4"
                        style={{ touchAction: 'pan-y' }}
                        onTouchStart={onFrameSwipeStart}
                        onTouchMove={onFrameSwipeMove}
                        onTouchEnd={onFrameSwipeEnd}
                    >
                        {totalPages > 1 && (
                            <button type="button" onClick={prevPage} aria-label="Trang khung trước" className={NUT_TRANG_KHUNG}>
                                <ChevronLeft size={44} strokeWidth={3} />
                            </button>
                        )}
                        <div className="grid grid-cols-5 grid-rows-2 gap-4 min-h-[208px]">
                            {displayedFrames.map((frame) => (
                                <motion.div key={frame.id} onClick={async () => {
                                    if (frameSwipeRef.current.dragged) return;
                                    // Khung khách tự chọn đã đủ ô: mở nút In ngay, không đợi khung mặc định còn đang tải (mạng yếu).
                                    if (await handleSelectFrame(frame)) setFramesLoaded(true);
                                }}
                                    className={`w-24 h-24 rounded-full border-[4px] cursor-pointer overflow-hidden ${selectedFrame.id === frame.id ? 'border-[#7B5E43]' : 'border-gray-300'}`}
                                    style={{ backgroundColor: frame.color || '#fff' }}
                                >
                                    {(frame.icon_url || frame.url) && (
                                        <img src={frame.icon_url || frame.url} className="w-full h-full object-cover" alt="frame" />
                                    )}
                                </motion.div>
                            ))}
                        </div>
                        {totalPages > 1 && (
                            <button type="button" onClick={nextPage} aria-label="Trang khung sau" className={NUT_TRANG_KHUNG}>
                                <ChevronRight size={44} strokeWidth={3} />
                            </button>
                        )}
                    </div>

                    <motion.button
                        onClick={() => handlePrint()}
                        disabled={isUploading || !framesLoaded || isFiltering || dangTaiKhung}
                        className={`bg-[#D5B895] text-white text-xl px-20 py-4 rounded-[2rem] shadow-xl font-bold font-serif uppercase tracking-widest transition-opacity duration-300 ${isUploading ? 'opacity-70 cursor-not-allowed' : ((!framesLoaded || isFiltering || dangTaiKhung) ? 'opacity-40 cursor-not-allowed' : 'active:scale-95')}`}
                    >
                        {isUploading ? "Đang xử lý..." : isFiltering ? "Đang áp hiệu ứng..." : dangTaiKhung ? "Đang tải khung..." : "In Ảnh"}
                    </motion.button>
                </div>
            </div>

            {/* Fullscreen block overlay while printing */}
            {isUploading && (
                <div className="absolute inset-0 z-[100] flex items-center justify-center bg-[#FFF8E7]/80 backdrop-blur-md rounded-3xl">
                    <div className="flex flex-col items-center gap-5 bg-white/90 rounded-3xl px-16 py-12 shadow-2xl border border-[#D5B895]/30">
                        {/* Pulsing logo ring */}
                        <div className="relative flex items-center justify-center">
                            <div className="absolute w-24 h-24 rounded-full bg-[#7B5E43]/10 animate-ping" />
                            <div className="w-16 h-16 rounded-full border-4 border-[#D5B895]/30 border-t-[#7B5E43] animate-spin" />
                        </div>
                        <p className="text-[#3F3127] text-2xl font-serif font-bold tracking-widest uppercase mt-2">Đang in ảnh</p>
                        <div className="flex gap-1.5">
                            {[0, 1, 2].map(i => (
                                <div key={i} className="w-2 h-2 rounded-full bg-[#7B5E43]"
                                    style={{ animation: `bounce 1s ease-in-out ${i * 0.2}s infinite` }} />
                            ))}
                        </div>
                        <p className="text-[#7B5E43]/60 text-sm font-medium text-center w-full px-4 leading-relaxed whitespace-nowrap">Vui lòng không chạm vào màn hình</p>
                    </div>
                </div>
            )}

            {errorDialog.show && (
                <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-6">
                    <div className="w-full max-w-md rounded-3xl border border-[#E7D3B7] bg-white p-7 text-center shadow-2xl">
                        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-red-50 text-red-500">
                            <AlertCircle size={34} />
                        </div>
                        <h3 className="mb-3 text-2xl font-black text-[#3F3127]">{errorDialog.title}</h3>
                        <p className="mx-auto mb-6 max-w-sm whitespace-pre-line text-base font-semibold leading-relaxed text-[#7B5E43]">
                            {errorDialog.message}
                        </p>
                        {errorDialog.daIn ? (
                            <div className="flex justify-center gap-3">
                                <button
                                    type="button"
                                    onClick={() => { setErrorDialog({ show: false, title: '', message: '' }); handlePrint(); }}
                                    className="min-h-12 rounded-2xl bg-[#D5B895] px-8 text-base font-extrabold text-white shadow-md active:scale-95"
                                >
                                    Thử lại
                                </button>
                                <button
                                    type="button"
                                    onClick={() => resetSession()}
                                    className="min-h-12 rounded-2xl border-2 border-[#D5B895] bg-white px-8 text-base font-extrabold text-[#7B5E43] shadow-md active:scale-95"
                                >
                                    Kết thúc
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                onClick={() => setErrorDialog({ show: false, title: '', message: '' })}
                                className="min-h-12 rounded-2xl bg-[#D5B895] px-10 text-base font-extrabold text-white shadow-md active:scale-95"
                            >
                                Đã hiểu
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

export default Edit;
