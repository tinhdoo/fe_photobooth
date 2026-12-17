export function acceptedJob(job, sessionId) {
    return !!job && job.session_uuid === sessionId && ['sent', 'pending'].includes(job.status);
}

export function requireJob(job, sessionId) {
    if (!acceptedJob(job, sessionId)) {
        const error = new Error(job?.error_message || 'Chưa xác nhận lệnh in. Nhờ nhân viên kiểm tra hàng đợi.');
        error.unconfirmed = true;
        throw error;
    }
}

export async function withDeadline(promise, label, ms = 15000) {
    let timer;
    try {
        return await Promise.race([promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(label + ' quá thời gian chờ.')), ms);
        })]);
    } finally {
        clearTimeout(timer);
    }
}

export function printImage(src, ms = 15000) {
    if (!src) return Promise.reject(new Error('Thiếu ảnh trong ô in.'));
    const image = new Image();
    return withDeadline(new Promise((resolve, reject) => {
        image.crossOrigin = 'anonymous';
        image.onload = () => image.naturalWidth && image.naturalHeight
            ? resolve(image) : reject(new Error('Ảnh in không hợp lệ.'));
        image.onerror = () => reject(new Error('Không tải được ảnh hoặc khung. Vui lòng thử lại.'));
        image.src = src;
    }), 'Tải ảnh in', ms).finally(() => {
        image.onload = image.onerror = null;
        if (!image.complete) image.removeAttribute('src');
    });
}
