import assert from 'node:assert/strict';
import { deleteWorkspaceDocument } from '../lib/documentDeletion.js';

function fixture(initial) {
  const records = new Map([['workspaceDocuments/doc-1', structuredClone(initial)]]);
  const members = new Set(['workspaces/team-1/members/uploader']); const removed = [];
  const db = {
    doc(path) { return { path, async update(values) { Object.assign(records.get(path), values); } }; },
    async runTransaction(callback) {
      const transaction = {
        async get(reference) { const data = records.get(reference.path); return { exists: members.has(reference.path) || Boolean(data), data: () => data, get: (field) => data?.[field] }; },
        update(reference, values) { Object.assign(records.get(reference.path), values); },
      };
      return callback(transaction);
    },
  };
  const bucket = { file(path) { return { async delete() { removed.push(path); if (initial.failDelete) throw new Error('storage failure'); } }; } };
  return { db, bucket, records, removed };
}

const base = { documentId: 'doc-1', workspaceId: 'team-1', uploaderId: 'uploader', status: 'READY', name: 'private.pdf', contentType: 'application/pdf', size: 20 };
const fixtureReady = fixture(base);
assert.deepEqual(await deleteWorkspaceDocument(fixtureReady.db, fixtureReady.bucket, 'uploader', { workspaceId: 'team-1', documentId: 'doc-1' }), { deleted: true });
assert.deepEqual(fixtureReady.removed, ['workspaces/team-1/uploads/uploader/doc-1']);
assert.equal(fixtureReady.records.get('workspaceDocuments/doc-1').status, 'DELETED');
assert.equal(fixtureReady.records.get('workspaceDocuments/doc-1').name, '삭제된 문서');
await deleteWorkspaceDocument(fixtureReady.db, fixtureReady.bucket, 'uploader', { workspaceId: 'team-1', documentId: 'doc-1' });
assert.equal(fixtureReady.removed.length, 1, 'deletion retries are idempotent');

const fixtureUnauthorized = fixture(base);
await assert.rejects(deleteWorkspaceDocument(fixtureUnauthorized.db, fixtureUnauthorized.bucket, 'other-user', { workspaceId: 'team-1', documentId: 'doc-1' }), (error) => error.code === 'permission-denied');
assert.equal(fixtureUnauthorized.removed.length, 0);

const fixtureFailure = fixture({ ...base, status: 'REJECTED', failDelete: true });
await assert.rejects(deleteWorkspaceDocument(fixtureFailure.db, fixtureFailure.bucket, 'uploader', { workspaceId: 'team-1', documentId: 'doc-1' }), (error) => error.code === 'unavailable');
assert.equal(fixtureFailure.records.get('workspaceDocuments/doc-1').status, 'REJECTED');

await assert.rejects(deleteWorkspaceDocument(fixtureReady.db, fixtureReady.bucket, 'uploader', { workspaceId: '../team-1', documentId: 'doc-1' }), (error) => error.code === 'invalid-argument');
console.log('문서 삭제 권한·상태·복구·멱등성 fixture 통과');
