import { createHash, randomBytes } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { defineSecret } from 'firebase-functions/params';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import nodemailer from 'nodemailer';
import { createTaskRecord } from './taskModel.js';
import { createMeetingRecord } from './meetingModel.js';
import { cancelMeetupProposal as cancelMeetupProposalRecord, closeExpiredMeetupProposals, createMeetupProposal as createMeetupProposalRecord, listMeetupProposals as listMeetupProposalRecords, respondMeetupProposal as respondMeetupProposalRecord, updateMeetupProposal as updateMeetupProposalRecord } from './meetupModel.js';
import { generateMeetupSeriesOccurrences } from './meetupRecurrence.js';
import { listMeetupEvents as listMeetupEventRecords, respondMeetupEvent as respondToMeetupEvent } from './meetupEvents.js';
import { getMeetupOriginPreferences, updateMeetupOriginPreferences } from './meetupPreferences.js';
import { recommendMeetupLocations } from './meetupRecommendations.js';
import { listUnifiedCalendar } from './unifiedCalendar.js';
import { createMeetupVoteLink as createExternalMeetupVoteLink, getExternalMeetupVote as getExternalMeetupVoteDetails, listMeetupVoteLinks, revokeMeetupVoteLink as revokeExternalMeetupVoteLink, submitExternalMeetupVote } from './meetupExternalVotes.js';
import { respondToTaskRequest } from './taskResponses.js';
import { completeOverdueReviews } from './reviewTimeout.js';
import { markReviewNotificationRead, sendReviewReminders } from './reviewNotifications.js';
import { localTaskCandidates, openAiTaskCandidates, suggestTaskFromMessage } from './taskSuggestions.js';
import { openDirectMessage } from './directMessages.js';
import { setMemberBlock, listMemberBlocks, createMessageReport, listMessageReports as listReports, resolveMessageReport as resolveReport } from './chatSafety.js';
import { registerPushToken, removePushToken, sendPushForNotice, updatePushSettings } from './pushNotifications.js';
import { purgeQuarantinedAttachments, validateUploadedAttachment } from './attachmentGuard.js';
import { createWorkspaceDocumentRecord } from './workspaceDocuments.js';
import { extractWorkspaceDocument } from './documentExtractionCallable.js';
import { analyzeDocumentImage } from './documentVision.js';
import { suggestDocumentActionCandidates } from './documentActionCandidates.js';
import { deleteWorkspaceDocument } from './documentDeletion.js';
import { readDailyUsage, readRuntimeControls, setRuntimeControl } from './runtimeControls.js';
import { deleteAccountData } from './accountDeletion.js';

initializeApp();
const db = getFirestore();
const region = 'asia-northeast3';
const enforceAppCheck = process.env.TALKGO_ENFORCE_APP_CHECK === 'true';
const smtpUrl = defineSecret('INVITE_SMTP_URL');
const taskAiKey = defineSecret('OPENAI_API_KEY');
const kakaoRestApiKey = defineSecret('KAKAO_REST_API_KEY');
const inviteLifetimeMs = 7 * 24 * 60 * 60 * 1000;

export { validateUploadedAttachment, purgeQuarantinedAttachments };

export const createWorkspaceDocumentUpload = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return createWorkspaceDocumentRecord(db, user.uid, request.data);
});

export const extractWorkspaceDocumentText = onCall({ region, enforceAppCheck, timeoutSeconds: 120, memory: '1GiB' }, async (request) => {
  const user = await activeUser(request);
  return extractWorkspaceDocument(db, getStorage().bucket(), user.uid, request.data);
});

export const analyzeWorkspaceDocumentImage = onCall({ region, enforceAppCheck, timeoutSeconds: 120, memory: '1GiB', secrets: [taskAiKey] }, async (request) => {
  const user = await activeUser(request);
  return analyzeDocumentImage(db, user.uid, request.data, taskAiKey.value(), fetch, process.env.OPENAI_TASK_MODEL || 'gpt-4.1-mini');
});

export const suggestWorkspaceDocumentActions = onCall({ region, enforceAppCheck, timeoutSeconds: 60, secrets: [taskAiKey] }, async (request) => {
  const user = await activeUser(request);
  return suggestDocumentActionCandidates(db, user.uid, request.data, taskAiKey.value(), fetch, process.env.OPENAI_TASK_MODEL || 'gpt-4.1-mini');
});

export const deleteWorkspaceDocumentCallable = onCall({ region, enforceAppCheck, timeoutSeconds: 60 }, async (request) => {
  const user = await activeUser(request);
  return deleteWorkspaceDocument(db, getStorage().bucket(), user.uid, request.data);
});

export const createTask = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return createTaskRecord(db, user.uid, request.data);
});

export const createDm = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return openDirectMessage(db, user.uid, request.data);
});

export const blockMember = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return setMemberBlock(db, user.uid, request.data);
});

export const listBlockedMembers = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return listMemberBlocks(db, user.uid, request.data);
});

export const reportMessage = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return createMessageReport(db, user.uid, request.data);
});

export const listMessageReports = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return listReports(db, user.uid, request.data);
});

export const resolveMessageReport = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return resolveReport(db, user.uid, request.data);
});

export const createMeeting = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return createMeetingRecord(db, user.uid, request.data);
});

export const createMeetupProposal = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return createMeetupProposalRecord(db, user.uid, request.data);
});

export const listMeetupProposals = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return listMeetupProposalRecords(db, user.uid, request.data);
});

export const respondMeetupProposal = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return respondMeetupProposalRecord(db, user.uid, request.data);
});

export const updateMeetupProposal = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return updateMeetupProposalRecord(db, user.uid, request.data);
});

export const cancelMeetupProposal = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return cancelMeetupProposalRecord(db, user.uid, request.data);
});

export const listMeetupEvents = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return listMeetupEventRecords(db, user.uid, request.data);
});

export const respondMeetupEvent = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return respondToMeetupEvent(db, user.uid, request.data);
});

export const getMyMeetupOriginPreferences = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  if (request.data && Object.keys(request.data).length !== 0) throw new HttpsError('invalid-argument', '개인 출발 지역 설정 요청을 확인해 주세요.');
  return getMeetupOriginPreferences(db, user.uid);
});

export const updateMyMeetupOriginPreferences = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return updateMeetupOriginPreferences(db, user.uid, request.data);
});

export const recommendMeetupLocationsCallable = onCall({ region, enforceAppCheck, secrets: [kakaoRestApiKey], timeoutSeconds: 120 }, async (request) => {
  const user = await activeUser(request);
  return recommendMeetupLocations(db, user.uid, request.data, kakaoRestApiKey.value());
});

export const listMyUnifiedCalendar = onCall({ region, enforceAppCheck, timeoutSeconds: 120 }, async (request) => {
  const user = await activeUser(request);
  return listUnifiedCalendar(db, user.uid, request.data);
});

export const createMeetupVoteLink = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return createExternalMeetupVoteLink(db, user.uid, request.data);
});

export const listMeetupVoteLinksCallable = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return listMeetupVoteLinks(db, user.uid, request.data);
});

export const revokeMeetupVoteLink = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return revokeExternalMeetupVoteLink(db, user.uid, request.data);
});

export const getExternalMeetupVote = onCall({ region, enforceAppCheck }, async (request) => getExternalMeetupVoteDetails(db, request.data));

export const submitExternalMeetupVoteCallable = onCall({ region, enforceAppCheck }, async (request) => submitExternalMeetupVote(db, request.data));

export const expireMeetupProposals = onSchedule({ schedule: 'every 15 minutes', region, timeZone: 'Asia/Seoul', timeoutSeconds: 300 }, async () => {
  const result = await closeExpiredMeetupProposals(db);
  if (result.expired || result.hasMore) logger.info('Meetup proposal expiry sweep', result);
});

export const generateMeetupOccurrences = onSchedule({ schedule: 'every 15 minutes', region, timeZone: 'Asia/Seoul', timeoutSeconds: 300 }, async () => {
  const result = await generateMeetupSeriesOccurrences(db);
  if (result.occurrencesCreated || result.hasMore) logger.info('Meetup recurrence generation', result);
});

export const respondTask = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return respondToTaskRequest(db, user.uid, request.data);
});

export const completeExpiredReviews = onSchedule({ schedule: 'every 1 minutes', region, timeZone: 'Asia/Seoul', timeoutSeconds: 300 }, async () => {
  const result = await completeOverdueReviews(db);
  if (result.completed || result.skipped || result.hasMore) logger.info('Review timeout sweep', result);
  if (result.hasMore) logger.warn('Review timeout backlog remains for the next scheduled run', result);
  const reminders = await sendReviewReminders(db);
  if (reminders.sent) logger.info('Review reminders', reminders);
});

export const markNotificationRead = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  if (!request.data || typeof request.data !== 'object' || Array.isArray(request.data) || Object.keys(request.data).length !== 1) {
    throw new HttpsError('invalid-argument', '알림 ID를 확인해 주세요.');
  }
  await markReviewNotificationRead(db, user.uid, request.data.notificationId);
  return { notificationId: request.data.notificationId };
});

export const saveNotificationPreferences = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return updatePushSettings(db, user.uid, request.data);
});

export const registerPushSubscription = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return registerPushToken(db, user.uid, request.data);
});

export const removePushSubscription = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  return removePushToken(db, user.uid, request.data);
});

export const getRuntimeControlsCallable = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  if (user.customClaims?.talkgoOpsAdmin !== true) throw new HttpsError('permission-denied', '운영 권한이 필요합니다.');
  const [controls, usage] = await Promise.all([readRuntimeControls(db), readDailyUsage(db)]);
  return { ...controls, usage };
});

export const setRuntimeControlCallable = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  if (user.customClaims?.talkgoOpsAdmin !== true) throw new HttpsError('permission-denied', '운영 권한이 필요합니다.');
  return setRuntimeControl(db, user.uid, request.data);
});

export const deleteMyAccount = onCall({ region, enforceAppCheck, timeoutSeconds: 120 }, async (request) => {
  const user = await activeUser(request);
  if (!request.auth || typeof request.auth.token.auth_time !== 'number' || Date.now() / 1000 - request.auth.token.auth_time > 300) {
    throw new HttpsError('failed-precondition', '보안을 위해 다시 로그인한 뒤 5분 안에 계정 삭제를 요청해 주세요.');
  }
  if (!request.data || typeof request.data !== 'object' || Array.isArray(request.data) || Object.keys(request.data).length !== 1 || request.data.confirm !== true) {
    throw new HttpsError('invalid-argument', '계정 삭제 확인이 필요합니다.');
  }
  return deleteAccountData(db, user.uid, user.email!);
});

export const deliverNotificationPush = onDocumentCreated({ document: 'notifications/{notificationId}', region, retry: true }, async (event) => {
  if (!event.data) return;
  const result = await sendPushForNotice(db, event.params.notificationId, event.data.data());
  if (result !== 'skipped') logger.info('Notification push delivery', { notificationId: event.params.notificationId, result });
});

export const suggestTask = onCall({ region, enforceAppCheck, secrets: [taskAiKey], timeoutSeconds: 30 }, async (request) => {
  const user = await activeUser(request);
  const apiKey = taskAiKey.value()?.trim();
  if (process.env.FUNCTIONS_EMULATOR === 'true' && (process.env.TALKGO_AI_MOCK === '1' || !apiKey || apiKey === 'local-disabled')) {
    return suggestTaskFromMessage(db, user.uid, request.data, localTaskCandidates, true);
  }
  if (!apiKey || apiKey === 'local-disabled') throw new HttpsError('failed-precondition', 'AI API 키가 설정되지 않았습니다. 수동으로 업무를 작성해 주세요.');
  const model = process.env.OPENAI_TASK_MODEL || 'gpt-4.1-mini';
  return suggestTaskFromMessage(db, user.uid, request.data, (context) => openAiTaskCandidates(context, apiKey, model), false, model);
});

function field(data: unknown, key: string): string {
  const value = data && typeof data === 'object' ? (data as Record<string, unknown>)[key] : undefined;
  if (typeof value !== 'string' || !value.trim()) throw new HttpsError('invalid-argument', `${key} 값이 필요합니다.`);
  return value.trim();
}

async function activeUser(request: CallableRequest<unknown>): Promise<UserRecord> {
  if (!request.auth) throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
  const user = await getAuth().getUser(request.auth.uid);
  if (user.disabled || !user.email) throw new HttpsError('permission-denied', '활성 이메일 계정이 필요합니다.');
  return user;
}

async function ownerWorkspace(workspaceId: string, uid: string) {
  const workspaceRef = db.doc(`workspaces/${workspaceId}`);
  const [workspace, member] = await Promise.all([workspaceRef.get(), workspaceRef.collection('members').doc(uid).get()]);
  if (!workspace.exists || workspace.get('ownerId') !== uid || !member.exists || member.get('role') !== 'owner') {
    throw new HttpsError('permission-denied', '워크스페이스 장만 초대를 관리할 수 있습니다.');
  }
  return workspace;
}

function inviteLink(inviteId: string, token: string): string {
  const base = process.env.INVITE_APP_URL || (process.env.FUNCTIONS_EMULATOR === 'true' ? 'http://localhost:5173' : '');
  if (!base || (process.env.FUNCTIONS_EMULATOR !== 'true' && !base.startsWith('https://'))) {
    throw new HttpsError('failed-precondition', '초대 링크 HTTPS 주소가 설정되지 않았습니다.');
  }
  const url = new URL(`/invite/${inviteId}`, base);
  url.searchParams.set('token', token);
  return url.toString();
}

export const inviteMember = onCall({ region, enforceAppCheck, secrets: [smtpUrl] }, async (request) => {
  const user = await activeUser(request);
  const workspaceId = field(request.data, 'workspaceId');
  const invitedEmail = field(request.data, 'email').toLowerCase();
  if (invitedEmail.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(invitedEmail)) {
    throw new HttpsError('invalid-argument', '올바른 이메일 주소를 입력해 주세요.');
  }
  const workspace = await ownerWorkspace(workspaceId, user.uid);
  if (user.email!.toLowerCase() === invitedEmail) throw new HttpsError('already-exists', '본인은 이미 워크스페이스 멤버입니다.');
  if (process.env.FUNCTIONS_EMULATOR !== 'true' && (smtpUrl.value()?.trim() === 'not-configured' || !process.env.INVITE_FROM)) {
    throw new HttpsError('failed-precondition', '초대 메일 SMTP 설정이 없습니다.');
  }
  try {
    const existing = await getAuth().getUserByEmail(invitedEmail);
    if ((await workspace.ref.collection('members').doc(existing.uid).get()).exists) {
      throw new HttpsError('already-exists', '이미 워크스페이스 멤버입니다.');
    }
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
  }

  const token = randomBytes(32).toString('base64url');
  const invite = db.collection('workspaceInvites').doc();
  const link = inviteLink(invite.id, token);
  const expiresAt = Timestamp.fromMillis(Date.now() + inviteLifetimeMs);
  await invite.create({ workspaceId, invitedEmail, invitedBy: user.uid, tokenHash: createHash('sha256').update(token).digest('hex'), status: 'pending', createdAt: FieldValue.serverTimestamp(), expiresAt });

  try {
    if (process.env.FUNCTIONS_EMULATOR === 'true') {
      logger.info('Local workspace invitation', { workspaceId, invitedEmail, link });
    } else {
      const url = smtpUrl.value();
      const from = process.env.INVITE_FROM;
      if (!url || !from) throw new HttpsError('failed-precondition', '초대 메일 SMTP 설정이 없습니다.');
      await nodemailer.createTransport(url).sendMail({
        from,
        to: invitedEmail,
        subject: `${workspace.get('name')} 워크스페이스 초대`,
        text: `${workspace.get('name')} 워크스페이스에 초대되었습니다. 7일 안에 링크를 열고 초대받은 이메일 주소로 로그인하세요.\n\n${link}`,
      });
    }
  } catch (error) {
    try {
      await invite.update({ status: 'revoked', revokedAt: FieldValue.serverTimestamp() });
    } catch (revokeError) {
      logger.error('Failed to revoke unsent invitation', revokeError);
    }
    if (error instanceof HttpsError) throw error;
    logger.error('Invitation email failed', error);
    throw new HttpsError('internal', '초대 메일을 보내지 못했습니다.');
  }
  try {
    await invite.update({ emailSentAt: FieldValue.serverTimestamp() });
  } catch (error) {
    logger.warn('Invitation delivered without emailSentAt marker', error);
  }
  return process.env.FUNCTIONS_EMULATOR === 'true' ? { inviteId: invite.id, link } : { inviteId: invite.id };
});

export const listInvites = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  const workspaceId = field(request.data, 'workspaceId');
  await ownerWorkspace(workspaceId, user.uid);
  const snapshot = await db.collection('workspaceInvites').where('workspaceId', '==', workspaceId).get();
  return { invites: snapshot.docs.map((doc) => ({
    inviteId: doc.id,
    email: doc.get('invitedEmail') as string,
    status: doc.get('status') as string,
    expiresAt: (doc.get('expiresAt') as Timestamp).toDate().toISOString(),
  })) };
});

export const revokeInvite = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  const invite = db.doc(`workspaceInvites/${field(request.data, 'inviteId')}`);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(invite);
    if (!snapshot.exists) throw new HttpsError('not-found', '초대가 없습니다.');
    const workspaceId = snapshot.get('workspaceId');
    const [workspace, member] = await Promise.all([
      transaction.get(db.doc(`workspaces/${workspaceId}`)),
      transaction.get(db.doc(`workspaces/${workspaceId}/members/${user.uid}`)),
    ]);
    if (!workspace.exists || workspace.get('ownerId') !== user.uid || !member.exists || member.get('role') !== 'owner') {
      throw new HttpsError('permission-denied', '워크스페이스 장만 초대를 철회할 수 있습니다.');
    }
    if (snapshot.get('status') !== 'pending') throw new HttpsError('failed-precondition', '대기 중인 초대만 철회할 수 있습니다.');
    transaction.update(invite, { status: 'revoked', revokedAt: FieldValue.serverTimestamp() });
  });
  return { revoked: true };
});

export const acceptInvite = onCall({ region, enforceAppCheck }, async (request) => {
  const user = await activeUser(request);
  const inviteId = field(request.data, 'inviteId');
  const token = field(request.data, 'token');
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpsError('invalid-argument', '초대 링크가 올바르지 않습니다.');
  const invite = db.doc(`workspaceInvites/${inviteId}`);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(invite);
    if (!snapshot.exists || snapshot.get('tokenHash') !== createHash('sha256').update(token).digest('hex')) {
      throw new HttpsError('permission-denied', '초대 링크가 올바르지 않습니다.');
    }
    if (snapshot.get('status') !== 'pending') throw new HttpsError('failed-precondition', '이미 사용하거나 철회한 초대입니다.');
    if ((snapshot.get('expiresAt') as Timestamp).toMillis() <= Date.now()) throw new HttpsError('deadline-exceeded', '만료된 초대입니다.');
    if (snapshot.get('invitedEmail') !== user.email!.toLowerCase()) throw new HttpsError('permission-denied', '초대받은 이메일 주소로 로그인해 주세요.');
    const workspaceId = snapshot.get('workspaceId') as string;
    const workspace = await transaction.get(db.doc(`workspaces/${workspaceId}`));
    if (!workspace.exists) throw new HttpsError('not-found', '워크스페이스가 없습니다.');
    const profile = await transaction.get(db.doc(`users/${user.uid}`));
    const member = workspace.ref.collection('members').doc(user.uid);
    if ((await transaction.get(member)).exists) throw new HttpsError('already-exists', '이미 워크스페이스 멤버입니다.');
    transaction.create(member, { uid: user.uid, email: user.email!.toLowerCase(), displayName: user.displayName?.trim().slice(0, 80) || user.email!.split('@')[0], title: String(profile.get('title') || ''), bio: String(profile.get('bio') || ''), role: 'member', joinedAt: FieldValue.serverTimestamp() });
    transaction.create(db.doc(`users/${user.uid}/workspaces/${workspaceId}`), { workspaceId, name: workspace.get('name'), role: 'member', joinedAt: FieldValue.serverTimestamp() });
    transaction.update(invite, { status: 'accepted', acceptedBy: user.uid, acceptedAt: FieldValue.serverTimestamp() });
    return { workspaceId };
  });
});
