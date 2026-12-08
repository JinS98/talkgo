import { randomUUID } from 'node:crypto';
import { type Firestore, FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

export const runtimeFeatures = ['aiSuggestions', 'meetupRecommendations', 'externalVotes', 'uploads', 'pushNotifications'] as const;
export type RuntimeFeature = typeof runtimeFeatures[number];
const flagsRef = (db: Firestore) => db.doc('system/runtimeFlags');

export async function assertRuntimeFeature(db: Firestore, feature: RuntimeFeature): Promise<void> {
  const flags = await flagsRef(db).get();
  const featureEnabled = flags.get(`features.${feature}`) !== false;
  if (!featureEnabled || flags.get('incidentMode') === true) {
    throw new HttpsError('unavailable', '현재 이 기능을 잠시 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.');
  }
}

export async function setRuntimeControl(db: Firestore, actorId: string, value: unknown): Promise<{ updated: true }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '운영 설정을 확인해 주세요.');
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  const featureUpdate = keys.length === 2 && keys.includes('feature') && keys.includes('enabled')
    && runtimeFeatures.includes(input.feature as RuntimeFeature) && typeof input.enabled === 'boolean';
  const incidentUpdate = keys.length === 1 && typeof input.incidentMode === 'boolean';
  if (!featureUpdate && !incidentUpdate) throw new HttpsError('invalid-argument', '변경할 기능과 상태를 확인해 주세요.');

  const feature = featureUpdate ? input.feature as RuntimeFeature : null;
  const auditRef = db.doc(`system/operationsAudit/events/${randomUUID()}`);
  const controlRef = flagsRef(db);
  await db.runTransaction(async (transaction) => {
    const current = await transaction.get(controlRef);
    const before = feature ? current.get(`features.${feature}`) !== false : current.get('incidentMode') === true;
    const after = feature ? input.enabled as boolean : input.incidentMode as boolean;
    transaction.set(controlRef, feature
      ? { features: { [feature]: after }, updatedAt: FieldValue.serverTimestamp(), updatedBy: actorId }
      : { incidentMode: after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actorId }, { merge: true });
    transaction.create(auditRef, {
      actorId, action: feature ? 'FEATURE_TOGGLE' : 'INCIDENT_MODE', target: feature ?? 'incidentMode', before, after,
      createdAt: FieldValue.serverTimestamp(),
    });
  });
  return { updated: true };
}

export async function readRuntimeControls(db: Firestore) {
  const [flags, audit] = await Promise.all([
    flagsRef(db).get(), db.collection('system/operationsAudit/events').orderBy('createdAt', 'desc').limit(30).get(),
  ]);
  return {
    incidentMode: flags.get('incidentMode') === true,
    features: Object.fromEntries(runtimeFeatures.map((feature) => [feature, flags.get(`features.${feature}`) !== false])),
    updatedAt: flags.get('updatedAt')?.toDate?.().toISOString?.() ?? null,
    audit: audit.docs.map((item) => ({ id: item.id, ...item.data(), createdAt: item.get('createdAt')?.toDate?.().toISOString?.() ?? null })),
  };
}

export async function readDailyUsage(db: Firestore, now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const day = kst.toISOString().slice(0, 10).replaceAll('-', '');
  const minuteWindow = Math.floor(now.getTime() / 60_000) * 60_000;
  const [ai, meetup, upload, documentVision, documentActions, chat] = await Promise.all([
    db.doc(`usageCounters/${kst.toISOString().slice(0, 10)}_ai_global`).get(),
    db.doc(`meetupProviderUsage/${day}`).get(),
    db.doc(`usageCounters/${day}_upload_global`).get(),
    db.doc(`usageCounters/${day}_documentVision_global`).get(),
    db.doc(`usageCounters/${day}_documentActions_global`).get(),
    db.doc(`chatGlobalRateLimits/${minuteWindow}`).get(),
  ]);
  return {
    dayKst: kst.toISOString().slice(0, 10),
    aiSuggestionsToday: Number(ai.get('count') ?? 0),
    meetupRouteCallsToday: Number(meetup.get('routeCalls') ?? 0),
    meetupEstimatedCostWonToday: Number(meetup.get('estimatedCostWon') ?? 0),
    attachmentBytesToday: Number(upload.get('bytes') ?? 0),
    documentVisionCallsToday: Number(documentVision.get('count') ?? 0),
    documentActionCandidateCallsToday: Number(documentActions.get('count') ?? 0),
    chatMessagesCurrentMinute: Number(chat.get('windowStart') === minuteWindow ? chat.get('count') ?? 0 : 0),
  };
}
