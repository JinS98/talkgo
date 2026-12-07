export function titleFromMessage(content: string): string {
  const normalized = content.trim().replace(/\s+/g, ' ');
  const firstSentence = normalized.split(/(?<=[.!?。！？])\s+/u, 1)[0] || normalized;
  const title = firstSentence.slice(0, 90).trim().replace(/[.!?。！？]+$/u, '').trim();
  return title.length >= 2 ? title : '메시지 후속 업무';
}
