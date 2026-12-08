import assert from 'node:assert/strict';
import { validateDocumentActionOutput } from '../lib/documentActionCandidates.js';

const members = [{ uid: 'member-a', displayName: '한승진' }, { uid: 'member-b', displayName: '김민지' }];
const result = validateDocumentActionOutput({ candidates: [
  { kind: 'task', title: '보고서 검토', description: '초안 검토', dueAt: '2027-01-02T09:00:00.000Z', startsAt: null, endsAt: null, location: null, assigneeName: '한 승진', attendeeNames: [], confidence: 0.91 },
  { kind: 'meeting', title: '주간 회의', description: null, dueAt: null, startsAt: null, endsAt: null, location: null, assigneeName: null, attendeeNames: ['김민지', '외부 인원'], confidence: 0.7 },
  { kind: 'task', title: '다음 업무', description: null, dueAt: null, startsAt: null, endsAt: null, location: null, assigneeName: '없는 멤버', attendeeNames: [], confidence: 0.4 },
] }, members);
assert.equal(result[0].assigneeId, 'member-a'); assert.equal(result[0].assigneeMatch, 'matched');
assert.deepEqual(result[1].attendeeIds, ['member-b']); assert.deepEqual(result[1].attendeeNames, ['김민지', '외부 인원']);
assert.equal(result[2].assigneeId, null); assert.equal(result[2].assigneeMatch, 'unmatched');
assert.equal(result[2].dueAt, null);
assert.throws(() => validateDocumentActionOutput({ candidates: [{ kind: 'command', title: 'run shell', confidence: 1 }] }, members));
assert.throws(() => validateDocumentActionOutput({ candidates: [{ kind: 'task', title: 'x', confidence: 1, dueAt: 'tomorrow' }] }, members));
assert.throws(() => validateDocumentActionOutput({ candidates: Array(13).fill({ kind: 'task', title: '할 일', confidence: 1 }) }, members));
console.log('문서 업무·회의 후보 검증/멤버 매칭 fixture 통과');
