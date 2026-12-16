import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { useComposer, useRpc, type PluginHomepageSectionProps } from '@get-bb/plugin-sdk/app';
import { Button } from '../components/ui/button';
import type { rpcContract } from './contracts';
import { conversationMentionProvider } from './conversation-mentions';
import type { RecentConversation, RecentConversations } from './domain';
import { subscribeToConversationChips } from './draft-conversation-chips';
import { recentSpeakerLabel, recentTimingLabel } from './recent-conversations';
import { useChangedSignal } from './use-changed-signal';

export const ConversationsSection: ComponentType<PluginHomepageSectionProps> = () => {
  const rpc = useRpc<typeof rpcContract>();
  const composer = useComposer();
  const [recent, setRecent] = useState<RecentConversations | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const [added, setAdded] = useState<readonly string[]>([]);
  const observed = useRef(new Set<string>());

  useEffect(() => subscribeToConversationChips(ids => {
    for (const id of ids) observed.current.add(id);
    setAdded(ids);
  }), []);

  const refetch = useCallback(async () => {
    const current = ++request.current;
    try {
      const result = await rpc.call('conversations.recent', null);
      if (current !== request.current) return;
      setRecent(result);
      setError(null);
    } catch (cause) {
      if (current !== request.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [rpc]);

  useEffect(() => {
    void refetch();
    const timer = setInterval(refetch, 60_000);
    return () => {
      clearInterval(timer);
      request.current++;
    };
  }, [refetch]);
  useChangedSignal(refetch);

  if (error !== null) return <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>;
  if (recent === null) return null;

  const groups = [
    {title:'Live now', rows:recent.live, dot:'bg-emerald-500'},
    {title:'Ended in the last 2 hours', rows:recent.ended, dot:'bg-muted-foreground/40'},
  ];
  const listed = [...recent.live, ...recent.ended];
  if (listed.length === 0) return <p className="text-sm text-muted-foreground">No conversations right now.</p>;

  const attach = (conversation: RecentConversation) => {
    const {conversationId, title} = conversation;
    // The debounced observer can trail the draft. Check all known ids against the
    // composer itself so clicks can swap chips before the next observation.
    const ids = new Set([...listed.map(row => row.conversationId), ...observed.current]);
    for (const id of ids) {
      if (id !== conversationId) composer.experimental_removeMention?.({provider:conversationMentionProvider, id});
    }
    composer.insertMention({provider:conversationMentionProvider, id:conversationId, label:title});
    setAdded([conversationId]);
  };

  const now = Date.now();
  return (
    <div className="divide-y divide-border rounded-lg border border-border">
      {groups.filter(group => group.rows.length > 0).map(group => (
        <section key={group.title} aria-label={group.title}>
          <h3 className="px-3 pt-3 text-xs font-medium text-muted-foreground">{group.title}</h3>
          <ul className="divide-y divide-border">
            {group.rows.map(row => {
              const isAdded = added.includes(row.conversationId);
              const speakers = recentSpeakerLabel(row.speakerCount);
              return (
                <li key={row.conversationId} className="flex items-center gap-3 px-3 py-2">
                  <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${group.dot}`} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={row.title}>{row.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {recentTimingLabel(row, now)}{speakers && ` · ${speakers}`}
                    </p>
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={isAdded} onClick={() => attach(row)}>
                    {isAdded ? 'Added' : 'Attach'}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
};
