import type { ComposerStructuredDraft } from '@get-bb/plugin-sdk/app';
import { conversationMentionProvider } from './conversation-mentions';

type Listener = (ids: readonly string[]) => void;
const listeners = new Set<Listener>();
let ids: readonly string[] = [];

export function observeConversationChips(draft: ComposerStructuredDraft) {
  ids = draft.mentions.filter(mention => mention.provider === conversationMentionProvider).map(mention => mention.id);
  for (const listener of listeners) listener(ids);
}

export function subscribeToConversationChips(listener: Listener) {
  listeners.add(listener);
  listener(ids);
  return () => { listeners.delete(listener); };
}
