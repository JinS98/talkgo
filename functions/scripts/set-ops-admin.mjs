import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const [, , uid, action = 'grant'] = process.argv;
if (!uid || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) || !['grant', 'revoke'].includes(action)) {
  throw new Error('사용법: node functions/scripts/set-ops-admin.mjs <Firebase Auth UID> [grant|revoke]');
}

initializeApp();
const auth = getAuth();
const user = await auth.getUser(uid);
const claims = { ...(user.customClaims ?? {}) };
if (action === 'grant') claims.talkgoOpsAdmin = true;
else delete claims.talkgoOpsAdmin;
await auth.setCustomUserClaims(uid, claims);
process.stdout.write(`talkgoOpsAdmin ${action === 'grant' ? '부여' : '회수'} 완료: ${uid}\n`);
