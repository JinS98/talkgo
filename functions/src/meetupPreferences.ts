import { type Firestore, Timestamp } from 'firebase-admin/firestore';
import type { MeetupOriginPreferences, MeetupTransportMode } from '@talkgo/contracts/meetup';
import { HttpsError } from 'firebase-functions/v2/https';

const modes: MeetupTransportMode[] = ['WALK', 'TRANSIT', 'CAR', 'TAXI', 'OTHER'];

function validateArea(value: unknown, label: string, nullable: boolean): string | null {
  if (value === null && nullable) return null;
  if (typeof value !== 'string' || value.trim().length < 2 || value.trim().length > 80) {
    throw new HttpsError('invalid-argument', `${label}은(는) 2~80자로 입력해 주세요.`);
  }
  return value.trim();
}

export async function getMeetupOriginPreferences(db: Firestore, requesterId: string): Promise<MeetupOriginPreferences<Timestamp>> {
  const snapshot = await db.doc(`meetupPrivatePreferences/${requesterId}`).get();
  if (!snapshot.exists) return { originArea: null, transportMode: 'TRANSIT', dayOfOriginArea: null, dayOfTransportMode: null, shareOriginForRecommendations: false, updatedAt: null };
  const data = snapshot.data()!;
  return {
    originArea: typeof data.originArea === 'string' ? data.originArea : null,
    transportMode: modes.includes(data.transportMode) ? data.transportMode : 'TRANSIT',
    dayOfOriginArea: typeof data.dayOfOriginArea === 'string' ? data.dayOfOriginArea : null,
    dayOfTransportMode: modes.includes(data.dayOfTransportMode) ? data.dayOfTransportMode : null,
    shareOriginForRecommendations: data.shareOriginForRecommendations === true,
    updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt : null,
  };
}

export async function updateMeetupOriginPreferences(db: Firestore, requesterId: string, value: unknown): Promise<MeetupOriginPreferences<Timestamp>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '출발 지역 설정을 확인해 주세요.');
  const input = value as Record<string, unknown>;
  const allowed = ['originArea', 'transportMode', 'dayOfOriginArea', 'dayOfTransportMode', 'shareOriginForRecommendations'];
  if (Object.keys(input).length !== allowed.length || Object.keys(input).some((key) => !allowed.includes(key))
    || !modes.includes(input.transportMode as MeetupTransportMode)
    || input.dayOfTransportMode !== null && !modes.includes(input.dayOfTransportMode as MeetupTransportMode)
    || typeof input.shareOriginForRecommendations !== 'boolean') {
    throw new HttpsError('invalid-argument', '출발 지역과 교통수단 설정을 확인해 주세요.');
  }
  const valueToSave = {
    originArea: validateArea(input.originArea, '기본 출발 지역', true),
    transportMode: input.transportMode as MeetupTransportMode,
    dayOfOriginArea: validateArea(input.dayOfOriginArea, '당일 출발 지역', true),
    dayOfTransportMode: input.dayOfTransportMode as MeetupTransportMode | null,
    shareOriginForRecommendations: input.shareOriginForRecommendations as boolean,
    updatedAt: Timestamp.now(),
  };
  await db.doc(`meetupPrivatePreferences/${requesterId}`).set(valueToSave);
  return valueToSave;
}
