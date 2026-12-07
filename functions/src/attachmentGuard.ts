import { getStorage } from 'firebase-admin/storage';
import { onObjectFinalized } from 'firebase-functions/v2/storage';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';

const pathPattern = /^workspaces\/([A-Za-z0-9_-]{1,128})\/uploads\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/;
const maximumBytes = 10 * 1024 * 1024;
const allowed = new Set(['application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'text/csv']);

function actualTypeValid(contentType: string, bytes: Buffer): boolean {
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (contentType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === 'text/plain' || contentType === 'text/csv') {
    if (bytes.includes(0)) return false;
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch { return false; }
  }
  return false;
}

export const validateUploadedAttachment = onObjectFinalized({ region: 'asia-northeast3' }, async (event) => {
  const object = event.data;
  const match = object.name?.match(pathPattern);
  if (!object.name || !match || !object.bucket) return;
  const file = getStorage().bucket(object.bucket).file(object.name);
  const size = Number(object.size);
  const contentType = object.contentType || '';
  if (!Number.isSafeInteger(size) || size < 1 || size > maximumBytes || !allowed.has(contentType)) {
    await file.delete({ ignoreNotFound: true });
    logger.warn('Rejected attachment metadata', { name: object.name, size, contentType });
    return;
  }
  const [sample] = await file.download({ start: 0, end: Math.min(size - 1, 4095) });
  if (!actualTypeValid(contentType, sample)) {
    await file.delete({ ignoreNotFound: true });
    logger.warn('Rejected attachment signature', { name: object.name, contentType });
    return;
  }
  await file.setMetadata({ metadata: { ...(object.metadata || {}), scanStatus: 'ready', validatedAt: new Date().toISOString() } });
});

export const purgeQuarantinedAttachments = onSchedule({ schedule: 'every 24 hours', region: 'asia-northeast3', timeZone: 'Asia/Seoul', timeoutSeconds: 300 }, async () => {
  const bucket = getStorage().bucket();
  const [files] = await bucket.getFiles({ prefix: 'workspaces/' });
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  await Promise.all(files.filter((file) => file.name.includes('/uploads/') && file.metadata.metadata?.scanStatus !== 'ready'
    && Date.parse(file.metadata.timeCreated || '') < cutoff).map((file) => file.delete({ ignoreNotFound: true })));
});
