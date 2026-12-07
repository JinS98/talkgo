import Holidays from 'date-holidays';
import { type Firestore, Timestamp } from 'firebase-admin/firestore';
import type { MeetupEventRecord, MeetupRecurrenceRule, MeetupSeriesRecord } from '@talkgo/contracts/meetup';

const dayMs = 86_400_000;
const generationWindowMs = 90 * dayMs;
const maxOccurrencesPerSeries = 12;
const holidays = new Holidays('KR');

interface LocalDateTime { year: number; month: number; day: number; hour: number; minute: number; second: number; millisecond: number }
interface Candidate { occurrenceNumber: number; startsAt: Timestamp; endsAt: Timestamp }

function localParts(instant: Date, timeZone: string): LocalDateTime {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    year: Number(values.year), month: Number(values.month), day: Number(values.day),
    hour: Number(values.hour), minute: Number(values.minute), second: Number(values.second), millisecond: instant.getMilliseconds(),
  };
}

function localDateAtTime(date: Date, time: LocalDateTime, timeZone: string): Date {
  const target = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), time.hour, time.minute, time.second, time.millisecond);
  let guess = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = localParts(new Date(guess), timeZone);
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second, actual.millisecond);
    const delta = target - represented;
    if (delta === 0) break;
    guess += delta;
  }
  return new Date(guess);
}

function isPublicHoliday(date: Date): boolean {
  const noonUtc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12));
  const entries = holidays.isHoliday(noonUtc);
  return Array.isArray(entries) && entries.some((holiday) => holiday.type === 'public');
}

function enumerateCandidates(series: MeetupSeriesRecord<Timestamp>, now: Date): Candidate[] {
  const rule = series.recurrence;
  const start = series.startsAt.toDate();
  const end = series.endsAt.toDate();
  const anchor = localParts(start, series.timeZone);
  const anchorDate = new Date(Date.UTC(anchor.year, anchor.month - 1, anchor.day));
  const horizon = new Date(now.getTime() + generationWindowMs);
  const horizonLocal = localParts(horizon, series.timeZone);
  const horizonDate = new Date(Date.UTC(horizonLocal.year, horizonLocal.month - 1, horizonLocal.day));
  const anchorWeek = anchorDate.getTime() - anchorDate.getUTCDay() * dayMs;
  const duration = end.getTime() - start.getTime();
  const result: Candidate[] = [];
  let occurrenceNumber = 1;

  for (let date = anchorDate; date <= horizonDate; date = new Date(date.getTime() + dayMs)) {
    if (date.getTime() !== anchorDate.getTime() && rule.weekdays.includes(date.getUTCDay())) {
      const weekIndex = Math.floor((date.getTime() - anchorWeek) / (7 * dayMs));
      const monthIndex = (date.getUTCFullYear() - anchor.year) * 12 + date.getUTCMonth() - (anchor.month - 1);
      const active = rule.frequency === 'WEEKLY' ? true
        : rule.frequency === 'BIWEEKLY' ? weekIndex % 2 === 0
          : monthIndex >= 0;
      if (active) {
        const localStart = localDateAtTime(date, anchor, series.timeZone);
        const startsAt = Timestamp.fromDate(localStart);
        if ((!rule.until || startsAt.toMillis() <= rule.until.toMillis())
          && (!rule.skipHolidays || !isPublicHoliday(date))) {
          occurrenceNumber += 1;
          if (occurrenceNumber > series.generatedThrough) {
            result.push({ occurrenceNumber, startsAt, endsAt: Timestamp.fromMillis(startsAt.toMillis() + duration) });
            if (result.length >= maxOccurrencesPerSeries) break;
          }
          if (rule.count !== null && occurrenceNumber >= rule.count) break;
        }
        if (rule.until && startsAt.toMillis() > rule.until.toMillis()) break;
      }
    }
  }
  return result;
}

export async function generateMeetupSeriesOccurrences(db: Firestore, now = new Date()): Promise<{ seriesChecked: number; occurrencesCreated: number; hasMore: boolean }> {
  const activeSeries = await db.collection('meetupSeries').where('status', '==', 'ACTIVE').limit(100).get();
  let occurrencesCreated = 0;
  let hasMore = false;
  for (const seriesDoc of activeSeries.docs) {
    const seriesRef = seriesDoc.ref;
    const snapshot = await seriesRef.get();
    if (!snapshot.exists || snapshot.get('status') !== 'ACTIVE') continue;
    const series = snapshot.data() as MeetupSeriesRecord<Timestamp>;
    const candidates = enumerateCandidates(series, now);
    if (candidates.length === maxOccurrencesPerSeries) hasMore = true;
    if (candidates.length === 0) continue;

    const created = await db.runTransaction(async (transaction) => {
      const currentSnapshot = await transaction.get(seriesRef);
      if (!currentSnapshot.exists || currentSnapshot.get('status') !== 'ACTIVE') return 0;
      const current = currentSnapshot.data() as MeetupSeriesRecord<Timestamp>;
      if (current.revision !== series.revision || current.generatedThrough !== series.generatedThrough) return 0;
      const batch = candidates.filter((candidate) => candidate.occurrenceNumber > current.generatedThrough);
      const refs = batch.map(({ occurrenceNumber }) => db.doc(`meetupEvents/${seriesDoc.id}_${occurrenceNumber}`));
      const existing = await Promise.all(refs.map((ref) => transaction.get(ref)));
      let maxProcessed = current.generatedThrough;
      let count = 0;
      existing.forEach((eventSnapshot, index) => {
        const candidate = batch[index];
        maxProcessed = Math.max(maxProcessed, candidate.occurrenceNumber);
        if (eventSnapshot.exists) return;
        const event: MeetupEventRecord<Timestamp> = {
          workspaceId: current.workspaceId,
          proposalId: current.proposalId,
          proposalVersion: current.revision,
          participantIds: current.participantIds,
          title: current.title,
          startsAt: candidate.startsAt,
          endsAt: candidate.endsAt,
          timeZone: current.timeZone,
          location: current.location,
          status: 'CONFIRMED',
          createdAt: Timestamp.fromDate(now),
          updatedAt: Timestamp.fromDate(now),
          seriesId: seriesDoc.id,
          occurrenceNumber: candidate.occurrenceNumber,
        };
        transaction.create(refs[index], event);
        count += 1;
      });
      transaction.update(seriesRef, { generatedThrough: maxProcessed, updatedAt: Timestamp.fromDate(now) });
      return count;
    });
    occurrencesCreated += created;
  }
  if (activeSeries.size === 100) hasMore = true;
  return { seriesChecked: activeSeries.size, occurrencesCreated, hasMore };
}
