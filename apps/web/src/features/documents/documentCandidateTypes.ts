export interface ActionCandidate {
  id: string;
  documentId: string;
  kind: 'task' | 'meeting';
  title: string;
  description: string | null;
  dueAt: string | null;
  startsAt: string | null;
  endsAt: string | null;
  location: string | null;
  assigneeName: string | null;
  assigneeId: string | null;
  assigneeMatch: 'matched' | 'ambiguous' | 'unmatched' | 'not-applicable';
  attendeeNames: string[];
  attendeeIds: string[];
  confidence: number;
}
