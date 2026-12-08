import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { validateDocumentUpload } from '../lib/documentValidation.js';
import { createWorkspaceDocumentRecord } from '../lib/workspaceDocuments.js';

assert.equal(process.env.GCLOUD_PROJECT, 'demo-taskgo');
const app = initializeApp({ projectId: 'demo-taskgo' }, 'document-validation-test');
const db = getFirestore(app);
const suffix = Date.now().toString(36);
const workspaceId = `document-validation-${suffix}`;
const memberId = `member-${suffix}`;
const dateKey = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10).replaceAll('-', '');
const userHash = createHash('sha256').update(memberId).digest('hex');
const workspaceHash = createHash('sha256').update(workspaceId).digest('hex');
const counterRefs = [
  db.doc(`usageCounters/${dateKey}_uploadRequest_user_${userHash}`),
  db.doc(`usageCounters/${dateKey}_uploadRequest_workspace_${workspaceHash}`),
  db.doc(`usageCounters/${dateKey}_uploadRequest_global`),
];
const counterBefore = await Promise.all(counterRefs.map((ref) => ref.get()));

function zip(entries, { encryptedName } = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name);
    const plain = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const compressed = deflateRawSync(plain);
    const flags = name === encryptedName ? 1 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(plain.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x0314, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8); central.writeUInt16LE(8, 10); central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(plain.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, end]);
}

const types = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const contents = '[Content_Types].xml';
const docx = zip([[contents, '<Types/>'], ['word/document.xml', '<document><p>Hello</p></document>']]);
const xlsx = zip([[contents, '<Types/>'], ['xl/workbook.xml', '<workbook/>']]);

try {
  assert.equal(validateDocumentUpload('application/pdf', Buffer.from('%PDF-1.7\n')), true);
  assert.equal(validateDocumentUpload('application/pdf', Buffer.from('not a PDF')), false);
  assert.equal(validateDocumentUpload(types.docx, docx), true);
  assert.equal(validateDocumentUpload(types.xlsx, xlsx), true);
  assert.equal(validateDocumentUpload(types.xlsx, Buffer.from('%PDF-1.7')), false);
  assert.equal(validateDocumentUpload(types.docx, zip([[contents, '<Types/>'], ['word/document.xml', '<document/>'], ['word/vbaProject.bin', 'macro']])), false);
  assert.equal(validateDocumentUpload(types.xlsx, zip([[contents, '<Types/>'], ['xl/workbook.xml', '<workbook/>']], { encryptedName: 'xl/workbook.xml' })), false);
  assert.equal(validateDocumentUpload(types.docx, zip([[contents, '<Types/>'], ['word/document.xml', Buffer.alloc(2 * 1024 * 1024, 65)]])), false);
  assert.equal(validateDocumentUpload('text/plain', Buffer.from([0x61, 0x00, 0x62])), false);
  assert.equal(validateDocumentUpload('text/csv', Buffer.from([0xff, 0xfe, 0xfd])), false);

  await db.doc(`workspaces/${workspaceId}`).set({ name: 'Document test', ownerId: memberId, type: 'work' });
  await db.doc(`workspaces/${workspaceId}/members/${memberId}`).set({ uid: memberId, role: 'owner' });
  const record = await createWorkspaceDocumentRecord(db, memberId, { workspaceId, name: 'safe.docx', contentType: types.docx, size: docx.length });
  assert.match(record.storagePath, new RegExp(`^workspaces/${workspaceId}/uploads/${memberId}/`));
  assert.equal((await db.doc(`workspaceDocuments/${record.documentId}`).get()).get('status'), 'PENDING');
  await assert.rejects(createWorkspaceDocumentRecord(db, 'outsider', { workspaceId, name: 'safe.docx', contentType: types.docx, size: docx.length }), { code: 'permission-denied' });
  await assert.rejects(createWorkspaceDocumentRecord(db, memberId, { workspaceId, name: 'renamed.txt', contentType: types.docx, size: docx.length }), { code: 'invalid-argument' });
  console.log('PASS: supported signatures, OOXML validation, macro/encryption/ZIP-bomb rejection, membership and metadata validation.');
} finally {
  const docs = await db.collection('workspaceDocuments').where('workspaceId', '==', workspaceId).get();
  const batch = db.batch();
  docs.docs.forEach((item) => batch.delete(item.ref));
  batch.delete(db.doc(`workspaces/${workspaceId}/members/${memberId}`));
  batch.delete(db.doc(`workspaces/${workspaceId}`));
  counterRefs.forEach((ref, index) => counterBefore[index].exists ? batch.set(ref, counterBefore[index].data()) : batch.delete(ref));
  await batch.commit();
  await deleteApp(app);
}
