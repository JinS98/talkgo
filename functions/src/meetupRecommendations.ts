import { createHash, randomUUID } from 'node:crypto';
import { type DocumentReference, type Firestore, Timestamp } from 'firebase-admin/firestore';
import type { MeetupOriginPreferences, MeetupPlaceRecommendationResult, MeetupPlaceSuggestion, MeetupProposalRecord, MeetupTransportMode } from '@talkgo/contracts/meetup';
import { HttpsError } from 'firebase-functions/v2/https';
import { requireMeetupWorkspace } from './workspaceType.js';
import { assertRuntimeFeature } from './runtimeControls.js';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const providerBase = 'https://dapi.kakao.com';
const maxParticipants = 10;
const maxCandidates = 3;
const maxMonthlyRouteCalls = 300;
const maxDailyRouteCalls = 30;
const maxMonthlyEstimatedCostWon = 3000;
const maxDailyEstimatedCostWon = 350;
const maxUserDailyRouteCalls = 20;
const maxWorkspaceDailyRouteCalls = 60;
const requestLeaseMs = 3 * 60 * 1000;
const requestCacheMs = 10 * 60 * 1000;

interface Coordinate { x: number; y: number }
interface Origin extends Coordinate { mode: MeetupTransportMode }
interface KakaoPlace extends Coordinate { id: string; name: string; address: string; placeUrl: string; categoryCode: string }

async function kakaoJson<T>(url: URL, apiKey: string, fetcher: typeof fetch): Promise<T> {
  const response = await fetcher(url, { headers: { Authorization: `KakaoAK ${apiKey}` }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Kakao API returned ${response.status}`);
  return await response.json() as T;
}

async function searchOrigin(area: string, apiKey: string, fetcher: typeof fetch): Promise<Coordinate | null> {
  const url = new URL(`${providerBase}/v2/local/search/keyword.json`);
  url.search = new URLSearchParams({ query: area, size: '1', sort: 'accuracy' }).toString();
  const result = await kakaoJson<{ documents?: { x: string; y: string }[] }>(url, apiKey, fetcher);
  const first = result.documents?.[0];
  if (!first) return null;
  const x = Number(first.x); const y = Number(first.y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function purposeCategories(text: string): string[] {
  if (/밥|식사|점심|저녁|맛집|식당|먹|회식/.test(text)) return ['FD6', 'CE7', 'AT4'];
  if (/카페|커피|디저트/.test(text)) return ['CE7', 'FD6', 'AT4'];
  if (/산책|공원|야외|나들이/.test(text)) return ['AT4', 'CT1', 'CE7'];
  return ['CT1', 'FD6', 'CE7'];
}

async function searchCandidates(center: Coordinate, categories: string[], apiKey: string, fetcher: typeof fetch): Promise<KakaoPlace[]> {
  const found = new Map<string, KakaoPlace>();
  for (const category of categories) {
    const url = new URL(`${providerBase}/v2/local/search/category.json`);
    url.search = new URLSearchParams({ category_group_code: category, x: String(center.x), y: String(center.y), radius: '20000', sort: 'distance', size: '15' }).toString();
    const result = await kakaoJson<{ documents?: { id: string; place_name: string; address_name: string; place_url: string; category_group_code: string; x: string; y: string }[] }>(url, apiKey, fetcher);
    for (const place of result.documents ?? []) {
      const x = Number(place.x); const y = Number(place.y);
      if (Number.isFinite(x) && Number.isFinite(y) && place.id) found.set(place.id, {
        id: place.id, name: place.place_name, address: place.address_name, placeUrl: place.place_url,
        categoryCode: place.category_group_code, x, y,
      });
    }
    if (found.size >= 9) break;
  }
  return [...found.values()].sort((a, b) => distance(center, a) - distance(center, b)).slice(0, maxCandidates);
}

function distance(a: Coordinate, b: Coordinate): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(b.y - a.y); const dLon = radians(b.x - a.x);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.y)) * Math.cos(radians(b.y)) * Math.sin(dLon / 2) ** 2;
  return 6_371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

async function transitMinutes(origin: Coordinate, destination: Coordinate, apiKey: string, fetcher: typeof fetch): Promise<number | null> {
  const url = new URL(`${providerBase}/v2/routing/publictraffic`);
  url.search = new URLSearchParams({ start_x: String(origin.x), start_y: String(origin.y), end_x: String(destination.x), end_y: String(destination.y) }).toString();
  const result = await kakaoJson<{ status?: string; routes?: { sections?: { guides?: unknown[] }; properties?: { totalTime?: number } }[] }>(url, apiKey, fetcher);
  if (result.status !== 'OK') return null;
  const seconds = result.routes?.[0]?.properties?.totalTime;
  return typeof seconds === 'number' && seconds > 0 ? Math.round(seconds / 60) : null;
}

function estimateMinutes(origin: Coordinate, destination: Coordinate, mode: MeetupTransportMode): number {
  const speedKph = mode === 'WALK' ? 4 : mode === 'CAR' ? 25 : mode === 'TAXI' ? 22 : 18;
  return Math.max(1, Math.round(distance(origin, destination) / speedKph * 60));
}

async function reserveProviderUsage(db: Firestore, requesterId: string, workspaceId: string, routeCalls: number, estimatedCostWon: number, now: Date, requestRef: DocumentReference, leaseId: string): Promise<MeetupPlaceRecommendationResult | null> {
  const seoulNow = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const dateKey = seoulNow.toISOString().slice(0, 10).replaceAll('-', '');
  const monthKey = dateKey.slice(0, 6);
  const monthRef = db.doc(`meetupProviderUsage/${monthKey}`);
  const dayRef = db.doc(`meetupProviderUsage/${dateKey}`);
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const userDayRef = db.doc(`usageCounters/${dateKey}_meetup_user_${hash(requesterId)}`);
  const workspaceDayRef = db.doc(`usageCounters/${dateKey}_meetup_workspace_${hash(workspaceId)}`);
  return db.runTransaction(async (transaction) => {
    const [monthSnapshot, daySnapshot, userDay, workspaceDay, request] = await Promise.all([
      transaction.get(monthRef), transaction.get(dayRef), transaction.get(userDayRef), transaction.get(workspaceDayRef), transaction.get(requestRef),
    ]);
    if (request.exists && Number(request.get('expiresAt') ?? 0) > now.getTime()) {
      if (request.get('status') === 'READY') return request.get('result') as MeetupPlaceRecommendationResult;
      if (request.get('status') === 'FAILED') throw new HttpsError('unavailable', '직전 장소 추천 요청이 실패했습니다. 잠시 후 새 요청을 해 주세요.');
      if (request.get('status') === 'PENDING' && Number(request.get('leaseExpiresAt') ?? 0) > now.getTime()) {
        throw new HttpsError('aborted', '같은 장소 추천을 처리 중입니다. 잠시 후 결과를 다시 불러와 주세요.');
      }
    }
    const monthCalls = Number(monthSnapshot.get('routeCalls') ?? 0);
    const monthCost = Number(monthSnapshot.get('estimatedCostWon') ?? 0);
    const dayCalls = Number(daySnapshot.get('routeCalls') ?? 0);
    const dayCost = Number(daySnapshot.get('estimatedCostWon') ?? 0);
    const userCalls = Number(userDay.get('routeCalls') ?? 0);
    const userCost = Number(userDay.get('estimatedCostWon') ?? 0);
    const workspaceCalls = Number(workspaceDay.get('routeCalls') ?? 0);
    const workspaceCost = Number(workspaceDay.get('estimatedCostWon') ?? 0);
    if (monthCalls + routeCalls > maxMonthlyRouteCalls || monthCost + estimatedCostWon > maxMonthlyEstimatedCostWon
      || dayCalls + routeCalls > maxDailyRouteCalls || dayCost + estimatedCostWon > maxDailyEstimatedCostWon
      || userCalls + routeCalls > maxUserDailyRouteCalls || userCost + estimatedCostWon > 700
      || workspaceCalls + routeCalls > maxWorkspaceDailyRouteCalls || workspaceCost + estimatedCostWon > 1200) {
      throw new HttpsError('resource-exhausted', '이번 달 장소 추천 API 사용 한도에 도달했습니다. 모임 장소를 직접 입력해 주세요.');
    }
    transaction.set(monthRef, { routeCalls: monthCalls + routeCalls, estimatedCostWon: monthCost + estimatedCostWon, updatedAt: Timestamp.fromDate(now) }, { merge: true });
    transaction.set(dayRef, { routeCalls: dayCalls + routeCalls, estimatedCostWon: Number(daySnapshot.get('estimatedCostWon') ?? 0) + estimatedCostWon, updatedAt: Timestamp.fromDate(now) }, { merge: true });
    transaction.set(userDayRef, { userId: requesterId, day: dateKey, routeCalls: userCalls + routeCalls, estimatedCostWon: userCost + estimatedCostWon, updatedAt: Timestamp.fromDate(now) }, { merge: true });
    transaction.set(workspaceDayRef, { workspaceId, day: dateKey, routeCalls: workspaceCalls + routeCalls, estimatedCostWon: workspaceCost + estimatedCostWon, updatedAt: Timestamp.fromDate(now) }, { merge: true });
    transaction.set(requestRef, { status: 'PENDING', leaseId, leaseExpiresAt: now.getTime() + requestLeaseMs, expiresAt: now.getTime() + requestLeaseMs }, { merge: true });
    return null;
  });
}

async function finishRecommendationRequest(db: Firestore, requestRef: DocumentReference, leaseId: string, result: MeetupPlaceRecommendationResult) {
  await db.runTransaction(async (transaction) => {
    const request = await transaction.get(requestRef);
    if (request.get('leaseId') === leaseId && request.get('status') === 'PENDING') {
      transaction.set(requestRef, { status: 'READY', result, expiresAt: Date.now() + requestCacheMs }, { merge: true });
    }
  });
}

function blank(reason: MeetupPlaceRecommendationResult['reason'], missingOriginCount: number): MeetupPlaceRecommendationResult {
  return { suggestions: [], missingOriginCount, routeFailureCount: 0, routeCalls: 0, estimatedCostWon: 0, reason };
}

export async function recommendMeetupLocations(db: Firestore, requesterId: string, value: unknown, apiKey: string, fetcher: typeof fetch = fetch): Promise<MeetupPlaceRecommendationResult> {
  await assertRuntimeFeature(db, 'meetupRecommendations');
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) throw new HttpsError('invalid-argument', '모임 장소 추천 요청을 확인해 주세요.');
  const input = value as Record<string, unknown>;
  if (typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId) || typeof input.proposalId !== 'string' || !idPattern.test(input.proposalId)
    || Object.keys(input).some((key) => !['workspaceId', 'proposalId'].includes(key))) throw new HttpsError('invalid-argument', '모임 공간과 제안 ID를 확인해 주세요.');

  const workspaceRef = db.doc(`workspaces/${input.workspaceId}`);
  const memberRef = db.doc(`workspaces/${input.workspaceId}/members/${requesterId}`);
  const proposalRef = db.doc(`meetupProposals/${input.proposalId}`);
  const [workspace, member, proposalSnapshot] = await Promise.all([workspaceRef.get(), memberRef.get(), proposalRef.get()]);
  requireMeetupWorkspace(workspace);
  if (!member.exists) throw new HttpsError('permission-denied', '모임 공간 멤버만 장소를 추천받을 수 있습니다.');
  if (!proposalSnapshot.exists || proposalSnapshot.get('workspaceId') !== input.workspaceId) throw new HttpsError('not-found', '모임 제안을 찾을 수 없습니다.');
  const proposal = proposalSnapshot.data() as MeetupProposalRecord<Timestamp>;
  if (!proposal.eligibleMemberIds.includes(requesterId)) throw new HttpsError('permission-denied', '이 모임 참석 대상만 장소를 추천받을 수 있습니다.');
  if (proposal.status !== 'OPEN') throw new HttpsError('failed-precondition', '응답 중인 모임 제안에서만 장소를 추천할 수 있습니다.');
  if (proposal.eligibleMemberIds.length > maxParticipants) throw new HttpsError('failed-precondition', '장소 추천은 참석자 10명 이하인 모임에서 사용할 수 있습니다. 장소를 직접 입력해 주세요.');
  if (!apiKey.trim()) return blank('API_NOT_CONFIGURED', proposal.eligibleMemberIds.length);

  const preferences = await Promise.all(proposal.eligibleMemberIds.map(async (uid) => {
    const snapshot = await db.doc(`meetupPrivatePreferences/${uid}`).get();
    if (!snapshot.exists || snapshot.get('shareOriginForRecommendations') !== true) return null;
    const data = snapshot.data() as MeetupOriginPreferences<Timestamp>;
    const area = data.dayOfOriginArea?.trim() || data.originArea?.trim();
    if (!area) return null;
    return { uid, area, mode: data.dayOfTransportMode ?? data.transportMode };
  }));
  const eligibleOrigins = preferences.filter((item): item is NonNullable<typeof item> => item !== null);
  const missingOriginCount = proposal.eligibleMemberIds.length - eligibleOrigins.length;
  if (eligibleOrigins.length === 0) return blank('NO_CONSENTED_ORIGINS', missingOriginCount);

  const routeCallsReserved = eligibleOrigins.filter(({ mode }) => mode === 'TRANSIT').length * maxCandidates;
  const categories = purposeCategories(`${proposal.title} ${proposal.description ?? ''}`);
  const estimatedCostWon = eligibleOrigins.length * 2 + categories.length * 2 + routeCallsReserved * 10;
  const requestKey = createHash('sha256').update(JSON.stringify([
    requesterId, input.workspaceId, input.proposalId, proposal.version,
    eligibleOrigins.map(({ uid, area, mode }) => [uid, area, mode]).sort(([left], [right]) => left.localeCompare(right)),
  ])).digest('hex');
  const requestRef = db.doc(`meetupRecommendationRequests/${requestKey}`);
  const leaseId = randomUUID();
  const cached = await reserveProviderUsage(db, requesterId, input.workspaceId, routeCallsReserved, estimatedCostWon, new Date(), requestRef, leaseId);
  if (cached) return cached;

  try {
  const geocoded = await Promise.all(eligibleOrigins.map(async (item) => {
    try { return { ...item, point: await searchOrigin(item.area, apiKey, fetcher) }; }
    catch { return { ...item, point: null }; }
  }));
  const origins = geocoded.filter((item): item is typeof geocoded[number] & { point: Coordinate } => item.point !== null);
  const failedGeocodes = geocoded.length - origins.length;
  if (origins.length === 0) {
    const result = { ...blank('NO_CONSENTED_ORIGINS', missingOriginCount), missingOriginCount: proposal.eligibleMemberIds.length, routeFailureCount: failedGeocodes, routeCalls: routeCallsReserved, estimatedCostWon };
    await finishRecommendationRequest(db, requestRef, leaseId, result);
    return result;
  }
  const center = { x: origins.reduce((sum, item) => sum + item.point.x, 0) / origins.length, y: origins.reduce((sum, item) => sum + item.point.y, 0) / origins.length };
  let places: KakaoPlace[];
  try { places = await searchCandidates(center, categories, apiKey, fetcher); }
  catch { throw new HttpsError('unavailable', '장소 검색을 일시적으로 사용할 수 없습니다. 직접 장소를 입력해 주세요.'); }
  if (places.length === 0) {
    const result = { ...blank('NO_CANDIDATES', missingOriginCount + failedGeocodes), routeFailureCount: failedGeocodes, routeCalls: routeCallsReserved, estimatedCostWon };
    await finishRecommendationRequest(db, requestRef, leaseId, result);
    return result;
  }

  const ranked: MeetupPlaceSuggestion[] = [];
  let routeFailureCount = failedGeocodes;
  let routeCalls = 0;
  for (const place of places) {
    const durations: (number | null)[] = [];
    for (let offset = 0; offset < origins.length; offset += 3) {
      const batch = origins.slice(offset, offset + 3);
      durations.push(...await Promise.all(batch.map(async (origin) => {
        if (origin.mode !== 'TRANSIT') return estimateMinutes(origin.point, place, origin.mode);
        routeCalls += 1;
        try {
          const minutes = await transitMinutes(origin.point, place, apiKey, fetcher);
          if (minutes === null) routeFailureCount += 1;
          return minutes;
        } catch { routeFailureCount += 1; return null; }
      })));
    }
    const valid = durations.filter((minutes): minutes is number => minutes !== null);
    if (valid.length === 0) continue;
    const averageMinutes = valid.reduce((sum, value) => sum + value, 0) / valid.length;
    const maximumMinutes = Math.max(...valid);
    const varianceMinutes = Math.sqrt(valid.reduce((sum, value) => sum + (value - averageMinutes) ** 2, 0) / valid.length);
    ranked.push({
      id: place.id, name: place.name, address: place.address, placeUrl: place.placeUrl,
      averageMinutes: Math.round(averageMinutes), maximumMinutes: Math.round(maximumMinutes), varianceMinutes: Math.round(varianceMinutes),
      routeCoverage: valid.length,
      poiScore: Math.max(0, Math.round(100 - distance(center, place) / 20_000 * 100)),
      purposeScore: categories.includes(place.categoryCode) ? 100 : 0,
      score: Math.round(averageMinutes * 0.45 + maximumMinutes * 0.3 + varianceMinutes * 0.25
        - Math.max(0, 100 - distance(center, place) / 20_000 * 100) * 0.05
        - (categories.includes(place.categoryCode) ? 5 : 0)),
    });
  }
  ranked.sort((a, b) => a.score - b.score);
  const result = { suggestions: ranked.slice(0, maxCandidates), missingOriginCount: missingOriginCount + failedGeocodes, routeFailureCount, routeCalls, estimatedCostWon, reason: ranked.length ? 'OK' as const : 'NO_CANDIDATES' as const };
  await finishRecommendationRequest(db, requestRef, leaseId, result);
  return result;
  } catch (error) {
    await db.runTransaction(async (transaction) => {
      const request = await transaction.get(requestRef);
      if (request.get('leaseId') === leaseId && request.get('status') === 'PENDING') {
        transaction.set(requestRef, { status: 'FAILED', expiresAt: Date.now() + 30_000 }, { merge: true });
      }
    });
    if (error instanceof HttpsError) throw error;
    throw new HttpsError('unavailable', '장소 검색을 일시적으로 사용할 수 없습니다. 직접 장소를 입력해 주세요.');
  }
}
