export interface TaskDueWarningInput {
  id: string;
  workspaceId: string;
  assigneeId: string;
  status: string;
  dueDate: Date;
  estimatedMinutes?: number | null;
}

export interface TaskDueWarning {
  sameDayCount: number;
  pendingCount: number;
  knownMinutes: number;
  missingEstimates: boolean;
  overEightHours: boolean;
}

const seoulDayFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });

function seoulDateKey(date: Date): string {
  const parts = seoulDayFormat.formatToParts(date);
  const value = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function buildTaskDueWarnings(tasks: TaskDueWarningInput[]): Map<string, TaskDueWarning> {
  const groups = new Map<string, TaskDueWarningInput[]>();
  for (const task of tasks) {
    if (['DONE', 'DECLINED', 'REVIEW_PENDING'].includes(task.status) || !task.workspaceId || !task.assigneeId || !Number.isFinite(task.dueDate.getTime())) continue;
    const key = JSON.stringify([task.workspaceId, task.assigneeId, seoulDateKey(task.dueDate)]);
    const group = groups.get(key) ?? [];
    group.push(task);
    groups.set(key, group);
  }

  const warnings = new Map<string, TaskDueWarning>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const knownMinutes = group.reduce((total, task) => total + (Number.isFinite(task.estimatedMinutes) && (task.estimatedMinutes ?? 0) > 0 ? task.estimatedMinutes! : 0), 0);
    const warning = {
      sameDayCount: group.length,
      pendingCount: group.filter(task => task.status === 'REQUESTED').length,
      knownMinutes,
      missingEstimates: group.some(task => !Number.isFinite(task.estimatedMinutes) || (task.estimatedMinutes ?? 0) <= 0),
      overEightHours: knownMinutes > 480,
    };
    for (const task of group) warnings.set(task.id, warning);
  }
  return warnings;
}
