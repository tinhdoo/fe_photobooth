import { useState, useRef, useEffect } from 'react';
import { motion } from 'framer-motion';
import { useWorkflow } from '../../context/WorkflowContext';
import { LAYOUTS } from '../../data/layouts';
import { ArrowLeft, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { getCurrentPricing, gioVang } from '../../utils/pricing';
import { docGhiChuBoCuc } from '../../utils/ghiChuBoCuc';

const layoutIconUrls = Object.fromEntries(
    Object.entries(import.meta.glob('../../assets/icons/*', { eager: true, query: '?url', import: 'default' }))
        .map(([path, url]) => [path.split('/').pop(), url])
);

const LayoutSelection = () => {
    const { nextStep, prevStep, sessionData, updateSessionData, configs } = useWorkflow();
    const isUploadFlow = sessionData.source === 'upload';
    
    // Giá theo khung giờ: màn đứng yên qua mốc giờ (14:00, 17:00...) vẫn đổi giá hiển thị nhờ nhịp 30 s. Khách chọn gói
    // là CHỐT giá cho cả lượt (sessionData.giaLuot) -> Chọn số lượng / In thêm không nhảy giá giữa chừng.
    const [, setNhip] = useState(0);
    useEffect(() => {
        const t = setInterval(() => setNhip((n) => n + 1), 30000);
        return () => clearInterval(t);
    }, []);
    const pricing = getCurrentPricing(configs);
    const layoutPrice = isUploadFlow ? pricing.mobile_price : pricing.price;
    // Đang trong khung giảm giá -> giá ngoài khung gạch ngang + nhãn "Giờ vàng · đến HH:MM".
    const vang = isUploadFlow ? null : gioVang(configs);
    const gioHet = vang && (vang.het.getHours() === 0 && vang.het.getMinutes() === 0
        ? '24:00'
        : `${String(vang.het.getHours()).padStart(2, '0')}:${String(vang.het.getMinutes()).padStart(2, '0')}`);
    const primaryTextColor = configs?.brand_text_primary || '#7B5E43';
    const secondaryTextColor = configs?.brand_text_secondary || '#5E6B78';
    const ghiChu = docGhiChuBoCuc(configs?.layout_notes);

    const handleSelect = (layout) => {
        updateSessionData('layout', layout);
        updateSessionData('printPrice', layoutPrice);
        updateSessionData('giaLuot', pricing);
        nextStep();
    };

    // Cả luồng UPLOAD lẫn chụp tại quầy đều dùng CHUNG bộ layout của kiosk (không phải layout
    // mobile riêng) -> upload cũng có strip/grid + frame giống hệt quầy (Edit/frame dùng chung).
    // Bỏ idPhoto: ảnh thẻ là LUỒNG RIÊNG, khách vào từ màn Welcome chứ không chọn ở đây.
    const availableLayouts = LAYOUTS.filter(layout => !layout.isMobileOnly && !layout.idPhoto);

    const [currentPage, setCurrentPage] = useState(0);
    const itemsPerPage = 4;
    const totalPages = Math.ceil(availableLayouts.length / itemsPerPage);
    const currentLayouts = availableLayouts.slice(currentPage * itemsPerPage, (currentPage + 1) * itemsPerPage);

    // Vuốt cảm ứng kéo sang 2 bên để chuyển trang (vẫn giữ 2 mũi tên). dragged: đánh dấu đã vuốt
    // để không kích nhầm chọn frame khi thả tay.
    const SWIPE_THRESHOLD = 50;
    const touchRef = useRef({ x: 0, dragged: false });
    const onSwipeStart = (e) => { touchRef.current = { x: e.touches[0].clientX, dragged: false }; };
    const onSwipeMove = (e) => {
        if (Math.abs(e.touches[0].clientX - touchRef.current.x) > 10) touchRef.current.dragged = true;
    };
    const onSwipeEnd = (e) => {
        const dx = e.changedTouches[0].clientX - touchRef.current.x;
        if (Math.abs(dx) > SWIPE_THRESHOLD) {
            if (dx < 0) setCurrentPage((curr) => Math.min(curr + 1, totalPages - 1)); // vuốt sang trái -> trang sau
            else setCurrentPage((curr) => Math.max(curr - 1, 0));                       // vuốt sang phải -> trang trước
        }
    };

    const renderMobilePreview = (layout) => {
        const frameClass = "bg-[#EAD3B2] shadow-sm border border-[#D5B895] rounded-sm";
        const slotClass = "bg-[#efece1] shadow-inner";

        if (layout.id === 'mobile_double_horizontal') {
            return (
                <div className={`w-[80%] aspect-[2/3] p-[3%] flex flex-col gap-[3%] pb-[12%] ${frameClass}`}>
                    <div className={`flex-1 ${slotClass}`} />
                    <div className={`flex-1 ${slotClass}`} />
                </div>
            );
        }

        if (layout.id === 'mobile_double_vertical') {
            return (
                <div className={`w-[95%] aspect-[3/2] p-[2.5%] flex gap-[2.5%] pb-[8%] ${frameClass}`}>
                    <div className={`flex-1 ${slotClass}`} />
                    <div className={`flex-1 ${slotClass}`} />
                </div>
            );
        }

        return (
            <div className={`w-[95%] aspect-[3/2] p-[2.5%] flex pb-[8%] ${frameClass}`}>
                <div className={`flex-1 ${slotClass}`} />
            </div>
        );
    };

    return (
        <div
            className="flex flex-col items-center justify-center w-full h-full relative p-8 bg-cover bg-center"
            style={{
                backgroundColor: '#FFF8E7',
                backgroundImage: configs?.['bg_choose-slot'] ? `url('${configs['bg_choose-slot']}')` : 'none'
            }}
        >
            <button
                onClick={prevStep}
                className="absolute top-6 left-6 flex items-center gap-2 px-6 py-3 bg-white rounded-full transition-none font-serif font-bold shadow-sm border border-[#D5B895]/20 z-10 active:scale-95"
                style={{ color: primaryTextColor }}
            >
                <ArrowLeft size={24} />
                <span>Quay lại</span>
            </button>

            <motion.h2
                initial={{ opacity: 0, y: -20 }}
                animate={{ opacity: 1, y: 0 }}
                className="text-5xl font-serif text-center mb-16 tracking-wider uppercase"
                style={{ color: primaryTextColor }}
            >
                Chọn bố cục
            </motion.h2>

            <div
                className="relative w-full max-w-7xl px-4 md:px-16 flex items-center justify-center"
                style={{ touchAction: 'pan-y' }}
                onTouchStart={onSwipeStart}
                onTouchMove={onSwipeMove}
                onTouchEnd={onSwipeEnd}
            >
                {currentPage > 0 && (
                    <button
                        onClick={() => setCurrentPage(curr => curr - 1)}
                        className="absolute -left-2 md:-left-4 lg:-left-12 z-10 p-3 bg-white rounded-full shadow-md border border-[#7B5E43]/10 transition-none active:scale-95"
                        style={{ color: primaryTextColor }}
                    >
                        <ChevronLeft size={32} />
                    </button>
                )}

                <div className="grid w-full grid-cols-2 gap-8 md:grid-cols-4">
                    {currentLayouts.map((layout, index) => (
                        <motion.div
                            key={layout.id}
                            initial={{ opacity: 0, x: 20 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{ delay: index * 0.1 }}
                            onClick={() => { if (touchRef.current.dragged) return; handleSelect(layout); }}
                            className="cursor-pointer flex flex-col items-center bg-white p-6 rounded-2xl shadow-sm border border-gray-100"
                        >
                            <div className="w-full aspect-[4/5] flex items-center justify-center mb-4">
                                {/* Cả luồng booth lẫn upload đều dùng icon ảnh (mobile có 6/7/8.png). */}
                                <img
                                    src={layoutIconUrls[layout.icon]}
                                    alt={layout.name}
                                    className={`w-full h-full object-contain ${layout.fullColorIcon ? '' : 'mix-blend-multiply opacity-90'}`}
                                />
                            </div>

                            <div className="text-center font-serif flex flex-col gap-2">
                                <h3 className="text-xl lg:text-2xl font-bold" style={{ color: primaryTextColor }}>{layout.name}</h3>
                                {vang ? (
                                    <div className="flex flex-col items-center gap-1.5 font-sans">
                                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-gradient-to-r from-[#FDE68A] to-[#FBBF24] px-3.5 py-1.5 text-sm font-bold uppercase tracking-wide text-[#78350F] shadow-sm">
                                            <Clock size={15} strokeWidth={2.5} />
                                            Giờ vàng · đến {gioHet}
                                        </span>
                                        <p className="flex items-baseline justify-center gap-2 whitespace-nowrap">
                                            <span className="text-base font-medium line-through opacity-60" style={{ color: secondaryTextColor }}>
                                                {vang.giaCu.toLocaleString('vi-VN')}
                                            </span>
                                            <span className="text-xl font-bold text-[#C2410C]">{layoutPrice.toLocaleString('vi-VN')} VNĐ</span>
                                        </p>
                                    </div>
                                ) : (
                                    <p className="text-sm font-sans font-medium uppercase tracking-wider whitespace-nowrap" style={{ color: secondaryTextColor }}>
                                        {layoutPrice.toLocaleString('vi-VN')} VNĐ
                                    </p>
                                )}
                                {String(ghiChu[layout.id] || '').trim() && (
                                    <p className="line-clamp-2 text-sm font-sans leading-snug" style={{ color: secondaryTextColor }}>
                                        {String(ghiChu[layout.id]).trim()}
                                    </p>
                                )}
                            </div>
                        </motion.div>
                    ))}
                </div>

                {currentPage < totalPages - 1 && (
                    <button
                        onClick={() => setCurrentPage(curr => curr + 1)}
                        className="absolute -right-2 md:-right-4 lg:-right-12 z-10 p-3 bg-white rounded-full shadow-md border border-[#7B5E43]/10 transition-none active:scale-95"
                        style={{ color: primaryTextColor }}
                    >
                        <ChevronRight size={32} />
                    </button>
                )}
            </div>

            {totalPages > 1 && (
                <div className="flex justify-center gap-2 mt-12">
                    {Array.from({ length: totalPages }).map((_, idx) => (
                        <button
                            key={idx}
                            onClick={() => setCurrentPage(idx)}
                            className="h-3 rounded-full transition-none"
                            style={{
                                width: currentPage === idx ? '2rem' : '0.75rem',
                                backgroundColor: currentPage === idx ? primaryTextColor : `${primaryTextColor}4d`
                            }}
                        />
                    ))}
                </div>
            )}
        </div>
    );
};

export default LayoutSelection;
