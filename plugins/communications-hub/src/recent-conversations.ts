import type { CaptureState, Conversation, RecentConversation, RecentConversations } from './domain';

const MINUTE = 60_000;
export const liveCaptureStates: readonly CaptureState[] = ['connecting', 'capturing', 'paused'];
export const endedCaptureStates: readonly CaptureState[] = ['ended', 'stopped', 'interrupted'];
export const recentCutoff = (now: number) => now - 120 * MINUTE;

export const effectiveStartFields = ['captureStartedAt', 'createdAt'] as const;
export const effectiveEndFields = ['captureEndedAt', 'lastReceivedAt'] as const;

export const isLiveCapture = (state: CaptureState) => liveCaptureStates.includes(state);

type Candidate = Pick<Conversation,
  'id' | 'title' | 'sourceId' | 'captureState' | 'roomId' |
  typeof effectiveStartFields[number] | typeof effectiveEndFields[number]
> & {speakerCount: number};

export function groupRecentConversations(conversations: readonly Candidate[], now: number): RecentConversations {
  const live: RecentConversation[] = [];
  const ended: (RecentConversation & {endedAt: number})[] = [];
  const cutoff = recentCutoff(now);
  for (const conversation of conversations) {
    const {id, title, sourceId, captureState, speakerCount, roomId} = conversation;
    const startedAt = conversation[effectiveStartFields[0]] ?? conversation[effectiveStartFields[1]];
    const row = {conversationId:id, title, source:sourceId, captureState, startedAt, speakerCount, roomId};
    if (isLiveCapture(captureState)) {
      live.push({...row, endedAt:null});
    } else if (endedCaptureStates.includes(captureState)) {
      const endedAt = conversation[effectiveEndFields[0]] ?? conversation[effectiveEndFields[1]];
      if (endedAt !== null && endedAt >= cutoff) ended.push({...row, endedAt});
    }
  }
  live.sort((a, b) => b.startedAt - a.startedAt || a.conversationId.localeCompare(b.conversationId));
  ended.sort((a, b) => b.endedAt - a.endedAt || a.conversationId.localeCompare(b.conversationId));
  return {live, ended};
}

export function recentSourceLabel(source: string): string {
  switch (source) {
    case 'zoom': return 'Zoom';
    case 'canvas': return 'BB Canvas';
    case 'ensembleworks': return 'EnsembleWorks';
    default: return source;
  }
}

export function recentRelativeTime(at: number, now: number): string {
  const minutes = Math.floor((now - at) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`;
  const days = Math.floor(minutes / (24 * 60));
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

export function recentTimingLabel(conversation: RecentConversation, now: number): string {
  const {source, startedAt, endedAt} = conversation;
  const timing = endedAt === null
    ? `started ${recentRelativeTime(startedAt, now)}`
    : `ended ${recentRelativeTime(endedAt, now)}`;
  return `${recentSourceLabel(source)} · ${timing}`;
}

export function recentSpeakerLabel(count: number): string | null {
  if (count === 0) return null;
  return count === 1 ? '1 speaker' : `${count} speakers`;
}
