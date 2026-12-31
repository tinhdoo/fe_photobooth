// Cloudflare R2 (S3-compatible) qua SigV4 tự ký — KHÔNG thêm dependency (nhẹ cho serverless).
// Dùng cho ảnh khách (folder booth/): egress R2 miễn phí -> giảm Cached Egress Supabase.
// Thuật toán SigV4 đã kiểm chứng khớp test-vector chính thức của AWS.

import crypto from 'node:crypto';

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function r2Config() {
    return {
        accountId: process.env.R2_ACCOUNT_ID || '',
        accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
        bucket: process.env.R2_PHOTOS_BUCKET || '',
        publicBase: (process.env.R2_PHOTOS_PUBLIC_URL || '').replace(/\/+$/, ''),
    };
}

export function isR2Configured() {
    const c = r2Config();
    return Boolean(c.accountId && c.accessKeyId && c.secretAccessKey && c.bucket && c.publicBase);
}

// Bật lưu ảnh khách lên R2 khi: PHOTO_STORAGE=r2 VÀ cấu hình R2 đủ. Mặc định (chưa set) -> Supabase.
export function photosUseR2() {
    return String(process.env.PHOTO_STORAGE || '').toLowerCase() === 'r2' && isR2Configured();
}

export function r2PublicUrl(key) {
    return `${r2Config().publicBase}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

function sha256hex(str) {
    return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}
function hmac(key, str) {
    return crypto.createHmac('sha256', key).update(str, 'utf8').digest();
}

// Ký SigV4, trả header cho 1 request R2 (S3). region 'auto' là chuẩn của R2.
function signHeaders({ method, key, canonicalQuery = '', payloadHash, contentType, cacheControl }) {
    const cfg = r2Config();
    const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
    const canonicalUri = '/' + [cfg.bucket, ...key.split('/')].map(encodeURIComponent).join('/');
    const region = 'auto';
    const service = 's3';

    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const dateStamp = amzDate.slice(0, 8);

    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = `${method}\n${canonicalUri}\n${canonicalQuery}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const scope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256hex(canonicalRequest)}`;

    const kDate = hmac('AWS4' + cfg.secretAccessKey, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    const headers = {
        'x-amz-date': amzDate,
        'x-amz-content-sha256': payloadHash,
        Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
    if (contentType) headers['Content-Type'] = contentType;
    // Cache-Control: gửi header không-ký (R2 lưu như metadata, giống Content-Type). URL ảnh là ngẫu
    // nhiên bất biến -> cache dài an toàn: trình duyệt cache ngay, custom domain (CDN) cache ở edge.
    if (cacheControl) headers['Cache-Control'] = cacheControl;
    return { url: `https://${host}${canonicalUri}`, headers };
}

// PUT object (dùng UNSIGNED-PAYLOAD qua HTTPS -> khỏi hash file lớn như .webm).
// cacheControl mặc định 1 năm + immutable: ảnh có URL ngẫu nhiên, nội dung không đổi.
export async function putR2Object(key, body, contentType, cacheControl = 'public, max-age=31536000, immutable') {
    const { url, headers } = signHeaders({ method: 'PUT', key, payloadHash: 'UNSIGNED-PAYLOAD', contentType, cacheControl });
    const resp = await fetch(url, { method: 'PUT', headers, body });
    if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(`R2 PUT ${resp.status}: ${text.slice(0, 300)}`);
    }
}

// Liệt kê khoá theo thứ tự tên, tối đa 1000 mỗi lần; gọi tiếp với startAfter = khoá cuối. Trả mảng khoá.
export async function listR2Keys(prefix, startAfter = '') {
    const thamSo = [['list-type', '2'], ['max-keys', '1000'], ['prefix', prefix], ...(startAfter ? [['start-after', startAfter]] : [])];
    const canonicalQuery = thamSo.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&'); // SigV4: đã đúng thứ tự tên
    const { url, headers } = signHeaders({ method: 'GET', key: '', canonicalQuery, payloadHash: EMPTY_SHA256 });
    const resp = await fetch(`${url}?${canonicalQuery}`, { method: 'GET', headers });
    const xml = await resp.text();
    if (!resp.ok) throw new Error(`R2 LIST ${resp.status}: ${xml.slice(0, 300)}`);
    const giai = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, k) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[k]));
    return [...xml.matchAll(/<Contents>[\s\S]*?<Key>([\s\S]*?)<\/Key>[\s\S]*?<\/Contents>/g)].map((m) => giai(m[1]));
}

// DELETE object. Trả true nếu xoá xong hoặc object không tồn tại (idempotent).
export async function deleteR2Object(key) {
    const { url, headers } = signHeaders({ method: 'DELETE', key, payloadHash: EMPTY_SHA256 });
    const resp = await fetch(url, { method: 'DELETE', headers });
    // 204 = đã xoá; 404 = không có (coi như xong).
    if (!resp.ok && resp.status !== 404) {
        const text = await resp.text().catch(() => '');
        throw new Error(`R2 DELETE ${resp.status}: ${text.slice(0, 300)}`);
    }
    return true;
}
