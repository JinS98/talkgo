export type MeetupProposalStatus = 'OPEN' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
export type MeetupVoteChoice = 'YES' | 'CHANGE_REQUEST' | 'DECLINE';
export type MeetupEventStatus = 'CONFIRMED' | 'CANCELLED';
export type MeetupOccurrenceAttendance = 'ATTENDING' | 'NOT_ATTENDING';
export type MeetupTransportMode = 'WALK' | 'TRANSIT' | 'CAR' | 'TAXI' | 'OTHER';

export interface MeetupOriginPreferences<TimestampValue> {
  originArea: string | null;
  transportMode: MeetupTransportMode;
  dayOfOriginArea: string | null;
  dayOfTransportMode: MeetupTransportMode | null;
  shareOriginForRecommendations: boolean;
  updatedAt: TimestampValue | null;
}

export interface MeetupPlaceSuggestion {
  id: string;
  name: string;
  address: string;
  placeUrl: string;
  averageMinutes: number;
  maximumMinutes: number;
  varianceMinutes: number;
  routeCoverage: number;
  poiScore: number;
  purposeScore: number;
  score: number;
}

export interface MeetupPlaceRecommendationResult {
  suggestions: MeetupPlaceSuggestion[];
  missingOriginCount: number;
  routeFailureCount: number;
  routeCalls: number;
  estimatedCostWon: number;
  reason: 'OK' | 'API_NOT_CONFIGURED' | 'NO_CONSENTED_ORIGINS' | 'NO_CANDIDATES';
}

export interface UnifiedCalendarItem {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  category: 'TASK_DEADLINE' | 'MEETING' | 'MEETUP';
}

export interface UnifiedBusyInterval { startsAt: string; endsAt: string }

export interface ListUnifiedCalendarRequest {
  startsAt: string;
  endsAt: string;
  cursor?: string | null;
}

export interface UnifiedCalendarResult {
  items: UnifiedCalendarItem[];
  busyIntervals: UnifiedBusyInterval[];
  nextCursor: string | null;
  workspaceCount: number;
}

export type MeetupVoteLinkStatus = 'ACTIVE' | 'USED' | 'REVOKED' | 'EXPIRED';

export interface MeetupExternalVoteLink<TimestampValue> {
  id: string;
  status: MeetupVoteLinkStatus;
  expiresAt: TimestampValue;
  createdAt: TimestampValue;
  choice: MeetupVoteChoice | null;
}

export interface ExternalMeetupVoteDetails {
  title: string;
  startsAt: string | null;
  endsAt: string | null;
  timeZone: string;
  location: string | null;
  responseDeadlineAt: string;
}

export interface ExternalMeetupVoteSubmission {
  token: string;
  choice: MeetupVoteChoice;
  respondentName: string;
  respondentEmail: string;
}
export type MeetupRecurrenceFrequency = 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';

export interface MeetupRecurrenceRequest {
  frequency: MeetupRecurrenceFrequency;
  weekdays: number[];
  until: string | null;
  count: number | null;
  skipHolidays: boolean;
}

export interface MeetupRecurrenceRule<TimestampValue> {
  frequency: MeetupRecurrenceFrequency;
  weekdays: number[];
  until: TimestampValue | null;
  count: number | null;
  skipHolidays: boolean;
}

export interface CreateMeetupProposalRequest {
  workspaceId: string;
  title: string;
  attendeeIds: string[];
  startsAt: string | null;
  endsAt: string | null;
  timeZone: string;
  location: string | null;
  description: string | null;
  responseDeadlineAt: string;
  recurrence?: MeetupRecurrenceRequest | null;
  sourceMessageId?: string | null;
}

export interface RespondMeetupProposalRequest {
  workspaceId: string;
  proposalId: string;
  proposalVersion: number;
  choice: MeetupVoteChoice;
  reason?: string;
}

export interface UpdateMeetupProposalRequest {
  workspaceId: string;
  proposalId: string;
  title: string;
  attendeeIds: string[];
  startsAt: string | null;
  endsAt: string | null;
  timeZone: string;
  location: string | null;
  description: string | null;
  responseDeadlineAt: string;
  recurrence?: MeetupRecurrenceRequest | null;
}

export interface CancelMeetupProposalRequest { workspaceId: string; proposalId: string }
export type MeetupProposalHistoryAction = 'UPDATED' | 'CANCELLED' | 'EXPIRED';

export interface MeetupProposalHistoryRecord<TimestampValue> {
  id: string;
  action: MeetupProposalHistoryAction;
  actorId: string;
  fromVersion: number;
  toVersion: number;
  changedFields: string[];
  createdAt: TimestampValue;
}

export interface MeetupVoteCounts {
  yes: number;
  changeRequest: number;
  decline: number;
}

export interface MeetupProposalRecord<TimestampValue> {
  workspaceId: string;
  createdById: string;
  eligibleMemberIds: string[];
  title: string;
  startsAt: TimestampValue | null;
  endsAt: TimestampValue | null;
  timeZone: string;
  location: string | null;
  description: string | null;
  responseDeadlineAt: TimestampValue;
  recurrence?: MeetupRecurrenceRule<TimestampValue> | null;
  sourceMessageId?: string;
  status: MeetupProposalStatus;
  version: number;
  voteCounts: MeetupVoteCounts;
  externalVoteLinkCount?: number;
  createdAt: TimestampValue;
  updatedAt: TimestampValue;
}

export interface MeetupVoteRecord<TimestampValue> {
  proposalVersion: number;
  voterId: string;
  choice: MeetupVoteChoice;
  respondedAt: TimestampValue;
  reason?: string;
}

export interface MeetupProposalWithVote<TimestampValue> extends MeetupProposalRecord<TimestampValue> {
  id: string;
  myVote: MeetupVoteChoice | null;
  history: MeetupProposalHistoryRecord<TimestampValue>[];
}

export interface MeetupEventRecord<TimestampValue> {
  workspaceId: string;
  proposalId: string;
  proposalVersion: number;
  participantIds: string[];
  title: string;
  startsAt: TimestampValue;
  endsAt: TimestampValue;
  timeZone: string;
  location: string | null;
  status: MeetupEventStatus;
  createdAt: TimestampValue;
  updatedAt: TimestampValue;
  cancelledAt?: TimestampValue;
  cancelledById?: string;
  seriesId?: string;
  occurrenceNumber?: number;
}

export interface MeetupEventWithAttendance<TimestampValue> extends MeetupEventRecord<TimestampValue> {
  id: string;
  myAttendance: MeetupOccurrenceAttendance | null;
}

export interface MeetupSeriesRecord<TimestampValue> {
  workspaceId: string;
  proposalId: string;
  participantIds: string[];
  title: string;
  location: string | null;
  startsAt: TimestampValue;
  endsAt: TimestampValue;
  timeZone: string;
  recurrence: MeetupRecurrenceRule<TimestampValue>;
  generatedThrough: number;
  revision: number;
  status: 'ACTIVE' | 'PAUSED' | 'CANCELLED' | 'COMPLETED';
  createdAt: TimestampValue;
  updatedAt: TimestampValue;
}

export interface MeetupAttendee {
  uid: string;
  displayName: string;
}
