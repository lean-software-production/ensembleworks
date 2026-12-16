// @vitest-environment jsdom
import { act, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { loadPluginApp, renderSlot } from '@get-bb/plugin-sdk/testing/app';
import type { ComposerStructuredDraft, ComposerView } from '@get-bb/plugin-sdk/app';
import type { RecentConversation, RecentConversations } from '../src/domain';

const now = Date.UTC(2026,11,16,12);
const provider = 'communications-conversation';
const live: RecentConversation = {
  conversationId:'A', title:'Review A', source:'canvas', captureState:'capturing',
  startedAt:now-30_000, endedAt:null, speakerCount:1, roomId:null,
};
const ended: RecentConversation = {
  conversationId:'B', title:'Review B', source:'zoom', captureState:'stopped',
  startedAt:now-8_000_000, endedAt:now-3_900_000, speakerCount:2, roomId:null,
};
const noRows: RecentConversations = {live:[], ended:[]};

const view: ComposerView = {
  scope:{kind:'new-thread', projectId:null}, layout:'compact',
  draft:{text:'', isEmpty:true, attachmentCount:0}, run:{isRunning:false, isSubmitting:false},
};
const chip = (row: RecentConversation, from = 0) => ({
  provider, id:row.conversationId, label:row.title, from, to:from + row.title.length,
});
const cleanups: (()=>void)[] = [];
afterEach(() => {
  for (const clear of cleanups.splice(0)) clear();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup(recent: () => RecentConversations = () => ({live:[live], ended:[ended]})) {
  const app = await loadPluginApp(() => import('../app'));
  const section = app.homepageSections.find(item=>item.id==='conversations');
  const customization = app.composerCustomizations.find(item=>item.id==='conversation-chips');
  expect(section).toMatchObject({title:'Conversations'});
  expect(customization?.scopes).toEqual(['new-thread']);
  const observe = (mentions: ComposerStructuredDraft['mentions']) => {
    const text = mentions.map(m=>m.label).join(' ');
    act(()=>customization!.richText!.onDraftChange!({text, mentions}, {...view,draft:{...view.draft,text,isEmpty:!text}}));
  };
  observe([]);
  cleanups.push(()=>observe([]));
  const slot = renderSlot(section!, {projectId:null}, {
    rpc:{'conversations.recent':recent},
    composer:{scope:view.scope,text:'Keep this text.'},
  });
  const row = (title: string) => within(slot.getByText(title).closest('li')!);
  return {slot, observe, row};
}

it('renders both groups, the effective times, the source and speaker labels', async () => {
  vi.spyOn(Date,'now').mockReturnValue(now);
  const extra = {...live, conversationId:'C', title:'Review C', source:'ensembleworks', startedAt:now-8*60_000, speakerCount:0};
  const {slot,row} = await setup(()=>({live:[live,extra], ended:[ended]}));
  await slot.findByText('Live now');
  expect(slot.getByText('Ended in the last 2 hours')).toBeTruthy();
  expect(row('Review A').getByText('BB Canvas · started just now · 1 speaker')).toBeTruthy();
  expect(row('Review B').getByText('Zoom · ended 1 h 5 min ago · 2 speakers')).toBeTruthy();
  expect(row('Review C').getByText('EnsembleWorks · started 8 min ago')).toBeTruthy();
});

it('swaps chips on rapid clicks while keeping typed text and reconciles Added from the observer', async () => {
  const {slot, observe, row} = await setup();
  await slot.findByText(live.title);
  fireEvent.click(row(live.title).getByRole('button',{name:'Attach'}));
  expect((row(live.title).getByRole('button',{name:'Added'}) as HTMLButtonElement).disabled).toBe(true);
  expect(slot.inspection.composer.mentions).toEqual([{provider, id:'A', label:live.title}]);

  await slot.behavior.setComposerText(slot.inspection.composer.text + 'More typing.');
  // Deliberately give the section no observer update before the second click.
  fireEvent.click(row(ended.title).getByRole('button',{name:'Attach'}));
  expect(slot.inspection.composer.mentions).toEqual([{provider,id:'B',label:ended.title}]);
  expect(slot.inspection.composer.text).toContain('Keep this text.');
  expect(slot.inspection.composer.text).toContain('More typing.');
  expect(slot.inspection.composer.text).not.toContain(live.title);
  expect((row(ended.title).getByRole('button',{name:'Added'}) as HTMLButtonElement).disabled).toBe(true);

  observe([{...chip(ended),provider:'unrelated'}, chip(live,20)]);
  expect(row(ended.title).getByRole('button',{name:'Attach'})).toBeTruthy();
  expect((row(live.title).getByRole('button',{name:'Added'}) as HTMLButtonElement).disabled).toBe(true);
  observe([]);
  expect(row(live.title).getByRole('button',{name:'Attach'})).toBeTruthy();
});

it('removes chips observed earlier that have since aged out of the list', async () => {
  let recent = {live:[live], ended:[ended]};
  const {slot, observe, row} = await setup(()=>recent);
  await slot.findByText(live.title);
  fireEvent.click(row(ended.title).getByRole('button',{name:'Attach'}));
  observe([chip(ended)]);
  observe([]);
  recent = {live:[live], ended:[]};
  await slot.behavior.emitRealtime('communications-changed', {});
  await slot.findByText(live.title);
  expect(slot.queryByText('Ended in the last 2 hours')).toBeNull();

  fireEvent.click(row(live.title).getByRole('button',{name:'Attach'}));
  expect(slot.inspection.composer.mentions).toEqual([{provider,id:'A',label:live.title}]);
});

it('shows the exact empty text and omits empty group headings', async () => {
  const {slot} = await setup(()=>noRows);
  expect(await slot.findByText('No conversations right now.', {exact:true})).toBeTruthy();
  expect(slot.queryByText('Live now')).toBeNull();
  expect(slot.queryByText('Ended in the last 2 hours')).toBeNull();
});

it('replaces a previously loaded list with the RPC error and recovers on the next change', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  let failure = false;
  const {slot} = await setup(()=>{
    if (failure) throw new Error('Recent conversations unavailable');
    return {live:[live],ended:[]};
  });
  await act(async()=>{});
  expect(slot.getByText(live.title)).toBeTruthy();
  failure = true;
  await slot.behavior.emitRealtime('communications-changed', {});
  expect(slot.getByRole('alert').textContent).toBe('Recent conversations unavailable');
  expect(slot.queryByText(live.title)).toBeNull();
  failure = false;
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});
  expect(slot.getByText(live.title)).toBeTruthy();
  expect(slot.queryByRole('alert')).toBeNull();
});
