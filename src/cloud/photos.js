import { memoryFields, validatePhoto } from '../local-content.js';
import { assertResult, requireNetwork } from './supabase.js';
import { partialSnapshot } from './realtime.js';

const BUCKET = 'garden-photos';
const PHOTO_EXTENSIONS = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif'
};
const SIGNED_LIFETIME = 3600;

async function uploadPhoto(connection, path, file, onProgress) {
  const { client, url, key } = connection;
  const session = assertResult(await client.auth.getSession(), '暂时无法恢复登录，请重试。').session;
  if (!session) throw new Error('请先验证邮箱，再上传照片。');
  // The Storage SDK uses fetch. Use the same Storage endpoint for the upload
  // so the original bytes can report progress through XHR.
  await new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', `${url}/storage/v1/object/${BUCKET}/${path}`);
    request.setRequestHeader('apikey', key);
    request.setRequestHeader('Authorization', `Bearer ${session.access_token}`);
    request.setRequestHeader('Content-Type', file.type);
    request.setRequestHeader('Cache-Control', 'max-age=0');
    request.setRequestHeader('x-upsert', 'false');
    request.timeout = 120000;
    request.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(Math.round(100 * event.loaded / event.total));
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(new Error('照片上传失败，请检查登录状态和云端存储设置后重试。'));
    };
    request.onerror = request.ontimeout = request.onabort = () =>
      reject(new Error('照片上传中断，请检查网络后重试。'));
    onProgress(0);
    request.send(file);
  });
}

export function createPhotos(connection, spaceId, readRows, write, pendingId) {
  const { client } = connection;
  const bucket = client.storage.from(BUCKET);
  const signed = new Map();
  let cleaning = null;

  function cleanRetired() {
    if (cleaning || !navigator.onLine) return;
    cleaning = (async () => {
      const { data, error } = await client.from('photo_retirements').select('storage_path').eq('space_id', spaceId).limit(100);
      if (error || !data.length) return;
      const paths = data.map(row => row.storage_path);
      const removed = await bucket.remove(paths);
      if (!removed.error) await client.from('photo_retirements').delete().eq('space_id', spaceId).in('storage_path', paths);
    })().catch(() => {}).finally(() => { cleaning = null; });
  }

  async function load(signal) {
    const rows = await readRows('photos', signal);
    const paths = new Set(rows.map(row => row.storage_path));
    const now = Date.now();
    for (const [path, entry] of signed.entries()) {
      if (!paths.has(path) || entry.expires <= now) signed.delete(path);
    }
    const needUrls = [...paths].filter(path => (signed.get(path)?.expires || 0) < now + 20 * 60 * 1000);
    let incomplete = false;
    for (let start = 0; start < needUrls.length; start += 100) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const batch = needUrls.slice(start, start + 100);
      let result;
      try {
        result = await bucket.createSignedUrls(batch, SIGNED_LIFETIME);
      } catch {
        incomplete = true;
        continue;
      }
      if (result?.error || !Array.isArray(result?.data)) {
        incomplete = true;
        continue;
      }
      const resolved = new Set();
      for (const item of result.data) {
        if (item?.path && item.signedUrl && !item.error) {
          signed.set(item.path, { url: item.signedUrl, expires: now + SIGNED_LIFETIME * 1000 });
          resolved.add(item.path);
        } else {
          incomplete = true;
        }
      }
      for (const path of batch) {
        if (!resolved.has(path)) incomplete = true;
      }
    }
    if (!incomplete) cleanRetired();
    const items = rows.map(row => ({
      id: row.id, caption: row.caption, alt: row.alt, date: row.photo_date?.slice(0, 10) || '',
      image: signed.get(row.storage_path)?.url || '', editable: true
    }));
    return incomplete ? partialSnapshot(items) : items;
  }

  async function save(value, onProgress = () => {}) {
    requireNetwork();
    const { caption, alt, date } = memoryFields(value);
    const patch = { caption, alt, photo_date: date || null };
    const intent = value.id || pendingId('photos', value.requestId);
    if (!value.id && !value.file) throw new Error('请先选择一张照片。');

    // An insert may have committed just before the network dropped.
    if (!value.id) {
      const previous = assertResult(await client.from('photos').select('id').eq('id', intent).eq('space_id', spaceId).maybeSingle(),
        '暂时无法检查照片是否已保存。');
      if (previous) {
        await write.refresh('photos');
        return;
      }
    }
    if (value.file) {
      const file = await validatePhoto(value.file);
      patch.storage_path = `${spaceId}/${intent}/${crypto.randomUUID()}.${PHOTO_EXTENSIONS[file.type]}`;
      await uploadPhoto(connection, patch.storage_path, file, onProgress);
      onProgress(null);
    }
    try {
      await write.save('photos', intent, patch, Boolean(value.id), '照片尚未确认保存，请检查连接后重试。');
    } catch (error) {
      // Definitive SQL errors permit cleanup. If the write result was lost,
      // keep the file until its reference can be determined by the database.
      if (patch.storage_path && /^[0-9A-Z]{5}$/.test(error.cause?.code || '')) {
        await bucket.remove([patch.storage_path]).catch(() => {});
      }
      throw error;
    }
    cleanRetired();
  }
  return { load, save, cleanRetired };
}
