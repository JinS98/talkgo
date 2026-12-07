import { getStorage } from 'firebase-admin/storage';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { onObjectFinalized } from 'firebase-functions/v2/storage';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { assertRuntimeFeature } from './runtimeControls.js';

const pathPattern = /^workspaces\/([A-Za-z0-9_-]{1,128})\/uploads\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/;
const maximumBytes = 10 * 1024 * 1024;
const allowed = new Set(['application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'text/csv']);
const userDailyBytes = 50 * 1024 * 1024;
const workspaceDailyBytes = 500 * 1024 * 1024;
const globalDailyBytes = 10 * 1024 * 1024 * 1024;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function dayKey(date: Date) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10).replaceAll('-', '');
}

async function reserveAttachment(name: string, workspaceId: string, userId: string, bytes: number): Promise<boolean> {
  const db = getFirestore();
  const day = dayKey(new Date());
  const ledgerRef = db.doc(`attachmentUsageLedger/${hash(name)}`);
  const userRef = db.doc(`usageCounters/${day}_upload_user_${hash(userId)}`);
  const workspaceRef = db.doc(`usageCounters/${day}_upload_workspace_${hash(workspaceId)}`);
  const globalRef = db.doc(`usageCounters/${day}_upload_global`);
  return db.runTransaction(async (transaction) => {
    const [ledger, user, workspace, global] = await Promise.all([
      transaction.get(ledgerRef), transaction.get(userRef), transaction.get(workspaceRef), transaction.get(globalRef),
    ]);
    if (ledger.exists) return ledger.get('status') === 'RESERVED' || ledger.get('status') === 'READY';
    const userUsed = Number(user.get('bytes') ?? 0);
    const workspaceUsed = Number(workspace.get('bytes') ?? 0);
    const globalUsed = Number(global.get('bytes') ?? 0);
    if (userUsed + bytes > userDailyBytes || workspaceUsed + bytes > workspaceDailyBytes || globalUsed + bytes > globalDailyBytes) return false;
    const now = Timestamp.now();
    transaction.create(ledgerRef, { objectName: name, day, workspaceId, userId, bytes, status: 'RESERVED', createdAt: now });
    transaction.set(userRef, { day, userId, bytes: userUsed + bytes, updatedAt: now });
    transaction.set(workspaceRef, { day, workspaceId, bytes: workspaceUsed + bytes, updatedAt: now });
    transaction.set(globalRef, { day, bytes: globalUsed + bytes, updatedAt: now });
    return true;
  });
}

async function markAttachmentReady(name: string) {
  const db = getFirestore();
  await db.doc(`attachmentUsageLedger/${hash(name)}`).update({ status: 'READY', validatedAt: Timestamp.now() });
}

async function releaseAttachment(name: string) {
  const db = getFirestore();
  const ledgerRef = db.doc(`attachmentUsageLedger/${hash(name)}`);
  await db.runTransaction(async (transaction) => {
    const ledger = await transaction.get(ledgerRef);
    if (!ledger.exists || ledger.get('status') !== 'RESERVED') return;
    const day = String(ledger.get('day'));
    const bytes = Number(ledger.get('bytes'));
    const userId = String(ledger.get('userId'));
    const workspaceId = String(ledger.get('workspaceId'));
    const userRef = db.doc(`usageCounters/${day}_upload_user_${hash(userId)}`);
    const workspaceRef = db.doc(`usageCounters/${day}_upload_workspace_${hash(workspaceId)}`);
    const globalRef = db.doc(`usageCounters/${day}_upload_global`);
    const [user, workspace, global] = await Promise.all([transaction.get(userRef), transaction.get(workspaceRef), transaction.get(globalRef)]);
    const now = Timestamp.now();
    transaction.set(userRef, { bytes: Math.max(0, Number(user.get('bytes') ?? 0) - bytes), updatedAt: now }, { merge: true });
    transaction.set(workspaceRef, { bytes: Math.max(0, Number(workspace.get('bytes') ?? 0) - bytes), updatedAt: now }, { merge: true });
    transaction.set(globalRef, { bytes: Math.max(0, Number(global.get('bytes') ?? 0) - bytes), updatedAt: now }, { merge: true });
    transaction.update(ledgerRef, { status: 'RELEASED', releasedAt: now });
  });
}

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
  const db = getFirestore();
  const file = getStorage().bucket(object.bucket).file(object.name);
  try { await assertRuntimeFeature(db, 'uploads'); } catch {
    await file.delete({ ignoreNotFound: true });
    logger.warn('Rejected attachment while uploads are disabled', { name: object.name });
    return;
  }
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
  if (!await reserveAttachment(object.name, match[1], match[2], size)) {
    await file.delete({ ignoreNotFound: true });
    logger.warn('Rejected attachment quota', { name: object.name, size });
    return;
  }
  try {
    await file.setMetadata({ metadata: { ...(object.metadata || {}), scanStatus: 'ready', validatedAt: new Date().toISOString() } });
    await markAttachmentReady(object.name);
  } catch (error) {
    await file.delete({ ignoreNotFound: true });
    await releaseAttachment(object.name);
    throw error;
  }
});

export const purgeQuarantinedAttachments = onSchedule({ schedule: 'every 24 hours', region: 'asia-northeast3', timeZone: 'Asia/Seoul', timeoutSeconds: 300 }, async () => {
  const bucket = getStorage().bucket();
  const [files] = await bucket.getFiles({ prefix: 'workspaces/' });
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const file of files.filter((candidate) => candidate.name.includes('/uploads/') && candidate.metadata.metadata?.scanStatus !== 'ready'
    && Date.parse(candidate.metadata.timeCreated || '') < cutoff)) {
    await releaseAttachment(file.name);
    await file.delete({ ignoreNotFound: true });
  }
});
