import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@get-bb/plugin-sdk/testing';
import plugin from '../server';
import { Hub } from '../src/hub';
import { recentRelativeTime } from '../src/recent-conversations';

const now = Date.UTC(2026, 11, 16, 12);
const cutoff = now - 2 * 60 * 60_000;

afterEach(() => vi.useRealTimers());

it('filters and orders captures by their effective timestamps and counts known speakers', () => {
  const db = new Database(':memory:');
  try {
    const hub = new Hub(db);
    const seed = (title: string, source: string, state: string, started: number | null, ended: number | null, received: number | null) => {
      const c = hub.ensureConversation(source, title, title);
      db.prepare('UPDATE conversations SET createdAt=?,captureState=?,captureStartedAt=?,captureEndedAt=?,lastReceivedAt=? WHERE id=?')
        .run(now - 90_000, state, started, ended, received, c.id);
      return c.id;
    };
    const connecting = seed('Connecting', 'ensembleworks', 'connecting', null, null, null);
    const capturing = seed('Capturing', 'canvas', 'capturing', now - 60_000, null, null);
    const paused = seed('Paused', 'zoom', 'paused', now - 120_000, now - 70_000, null);
    const stopped = seed('Stopped', 'canvas', 'stopped', null, now - 1000, null);
    const legacy = seed('Legacy', 'zoom', 'ended', null, null, now - 2000);
    const boundary = seed('Boundary', 'ensembleworks', 'interrupted', null, cutoff, now - 500);
    seed('Too old', 'zoom', 'ended', null, cutoff - 1, now);
    seed('Unknown end', 'zoom', 'interrupted', null, null, null);
    seed('Imported', 'import', 'idle', null, null, now);
    hub.appendSegments(capturing, [
      {speakerId:'Alex',speaker:'Alex'}, {speakerId:'Alex',speaker:'New label'},
      {speakerId:'Sam',speaker:null}, {speaker:'Alex'}, {speaker:'Alex'}, {speaker:null},
    ].map((speaker, i) => ({...speaker, sourceKey:String(i), text:'Passage',startMs:null,endMs:null})));

    const result = hub.recentConversations(now);
    expect(result.live.map(row => row.conversationId)).toEqual([capturing, connecting, paused]);
    expect(result.live[0]).toEqual({
      conversationId:capturing, title:'Capturing', source:'canvas', captureState:'capturing',
      startedAt:now - 60_000, endedAt:null, speakerCount:3, roomId:null,
    });
    expect(result.live[1]).toMatchObject({startedAt:now - 90_000, speakerCount:0});
    expect(result.live[2]).toMatchObject({endedAt:null});
    expect(result.ended.map(row => [row.conversationId, row.endedAt])).toEqual([
      [stopped, now - 1000], [legacy, now - 2000], [boundary, cutoff],
    ]);
    expect(hub.recentConversations(now + 1).ended.map(row => row.conversationId)).not.toContain(boundary);
  } finally {
    db.close();
  }
});

it('keeps the pause timestamp when a restart interrupts a paused capture', () => {
  const db = new Database(':memory:');
  try {
    vi.useFakeTimers();
    vi.setSystemTime(cutoff);
    const hub = new Hub(db);
    const {id} = hub.ensureConversation('zoom', 'pause', 'Paused capture');
    hub.setCapture(id, 'capturing');
    hub.setCapture(id, 'paused');
    expect(hub.recentConversations(now).live).toEqual([expect.objectContaining({conversationId:id, endedAt:null})]);
    vi.setSystemTime(now);
    hub.interruptActiveCaptures();
    expect(hub.recentConversations(now).ended).toEqual([expect.objectContaining({
      conversationId:id, captureState:'interrupted', endedAt:cutoff,
    })]);
    expect(hub.recentConversations(now + 1)).toEqual({live:[], ended:[]});
  } finally {
    db.close();
  }
});

it('returns the same recent rows through the RPC', async () => {
  const {bb,harness} = createFakePluginHost();
  try {
    await plugin(bb);
    const hub = new Hub(bb.storage.database());
    const {id} = hub.ensureConversation('canvas', 'review', 'Review');
    hub.setCapture(id, 'capturing');
    expect(await harness.behavior.callRpc('conversations.recent', null)).toEqual({
      live:[expect.objectContaining({conversationId:id, title:'Review', source:'canvas'})], ended:[],
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it('switches from hours to days once a time is a day old', () => {
  const ago = (minutes: number) => now - minutes * 60_000;
  expect(recentRelativeTime(ago(23 * 60 + 59), now)).toBe('23 h 59 min ago');
  expect(recentRelativeTime(ago(24 * 60), now)).toBe('1 day ago');
  expect(recentRelativeTime(ago(47 * 60 + 59), now)).toBe('1 day ago');
  expect(recentRelativeTime(ago(2283 * 60 + 35), now)).toBe('95 days ago');
});
