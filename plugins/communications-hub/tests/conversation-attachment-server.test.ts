import { afterEach, expect, it, vi } from 'vitest';
import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from '@get-bb/plugin-sdk/testing';
import plugin from '../server';
import { Hub } from '../src/hub';
import type { CaptureState } from '../src/domain';

const hosts: ReturnType<typeof createFakePluginHost>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

async function setup() {
  const host = createFakePluginHost({
    pluginId:'hub',
    sdk:{threads:{get:async ({threadId})=>makeThreadResponse({id:threadId})}},
  });
  hosts.push(host);
  await plugin(host.bb);
  const { behavior } = host.harness;
  const { hooks, mentionProviders } = host.harness.inspection.registrations;
  const hub = new Hub(host.bb.storage.database());
  const seed = (title: string, state: CaptureState = 'capturing', source = 'canvas') => {
    const {id} = hub.ensureConversation(source, title, title);
    hub.setCapture(id, state);
    return id;
  };
  const dispatch = (ids: string[], overrides: Parameters<typeof makeMessageDispatchHookContext>[0] = {}) => {
    const hook = hooks['message.dispatch'];
    expect(hook).toBeTypeOf('function');
    return hook!(makeMessageDispatchHookContext({
      thread:{id:'A', status:'pending'}, initiator:'user', input:{blocks:[{
        type:'text', text:ids.join(' '), mentions:ids.map((id, i)=>({
          start:i, end:i+1, resource:{kind:'plugin', pluginId:'hub', itemId:`communications-conversation:${id}`, label:id},
        })),
      }]}, ...overrides,
    }));
  };
  const call = (name: string, input = {}, threadId = 'A') => behavior.callAgentTool(name, input, {threadId});
  const json = async (name: string, input = {}, threadId = 'A') => JSON.parse(await call(name, input, threadId) as string);
  const current = (threadId = 'A') => json('communications_current', {}, threadId);
  const watch = () => behavior.callRpc('watch.get', {threadId:'A'});
  const room = (name: string, expiresAt?: number) => hub.createRoom({
    name, sourceId:'zoom', externalId:name, joinUrl:`https://example.test/${name}`, hostUser:'host', expiresAt,
  });
  return {host, hub, seed, dispatch, call, json, current, watch, room, mentionProviders};
}

it('registers the @ group, searches recent titles live first, and resolves bare IDs outside the window', async () => {
  const {seed, mentionProviders} = await setup();
  const now = Date.UTC(2026,11,16,12);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 180_000);
  const old = seed('Old review','ended');
  clock.mockReturnValue(now - 120_000);
  const ended = seed('Ended review','ended','zoom');
  clock.mockReturnValue(now - 60_000);
  const live = seed('Live review');
  clock.mockReturnValue(now);
  const provider = mentionProviders.find(provider => provider.id === 'communications-conversation');
  expect(provider).toMatchObject({label:'Conversations', triggers:['@']});
  const search = (query: string) => provider!.search({query, trigger:'@', threadId:null, projectId:null});
  expect(await search('REVIEW')).toEqual([
    {id:live, title:'Live review', subtitle:'Live · BB Canvas · started 1 min ago'},
    {id:ended, title:'Ended review', subtitle:'Ended · Zoom · ended 2 min ago'},
    {id:old, title:'Old review', subtitle:'Ended · BB Canvas · ended 3 min ago'},
  ]);
  expect((await provider!.resolve(live)).context).toMatch(/Live review.*live/i);
  for (let i = 0; i < 12; i++) seed(`Planning ${i}`);
  expect(await search('Planning')).toHaveLength(10);
  clock.mockReturnValue(now + 3 * 60 * 60_000);
  expect(await search('old')).toEqual([]);
  const {context} = await provider!.resolve(old);
  expect(context).toContain(old);
  expect(context).toContain('Old review');
  expect(context).toContain('ended');
  expect(context).toContain('communications_read');
  expect(context).toContain('communications_search');
  expect(context).toContain('reference material');
  await expect(async () => provider!.resolve('missing')).rejects.toThrow('That conversation no longer exists; remove its chip.');
});

it('attaches the first chip on the inline first message, and replaces the target and stops its watch', async () => {
  const {seed, hub, dispatch, current, watch} = await setup();
  const first = seed('First'), second = seed('Second');
  expect(await dispatch([first, second])).toEqual({action:'proceed'});
  expect(await current()).toMatchObject({attachment:{conversationId:first, cursor:0}});
  expect(await watch()).toEqual({watch:null});
  hub.startWatch('A');
  expect(await dispatch([second])).toEqual({action:'proceed'});
  expect(await current()).toMatchObject({attachment:{conversationId:second, cursor:0}});
  expect(await watch()).toEqual({watch:null});
  expect(await current('B')).toMatchObject({attachment:null});
});

it.each([false, true])('keeps the current attachment, cursor and watch (following room: %s)', async (followRoom) => {
  const {seed, hub, room, dispatch, current, watch} = await setup();
  const id = seed('Sitting');
  if (followRoom) {
    const {id:roomId} = room('Team');
    hub.setConversationRoom(id, roomId);
    hub.attachRoom('A', roomId);
  } else {
    hub.attach('A', id);
  }
  hub.appendSegments(id, [{sourceKey:'1', speaker:null, text:'A passage', startMs:null, endMs:null}]);
  hub.acknowledge('A', id, 1);
  hub.startWatch('A');
  const before = await current(), beforeWatch = await watch();
  const attach = vi.spyOn(Hub.prototype, 'attach');
  expect(await dispatch([id])).toEqual({action:'proceed'});
  expect(attach).not.toHaveBeenCalled();
  expect(await current()).toEqual(before);
  expect(await watch()).toEqual(beforeWatch);
});

it('leaves attachment alone for agent and system sends, queued re-attempts, or a missing chip', async () => {
  const {seed, hub, dispatch, current} = await setup();
  const old = seed('Old'), next = seed('Next');
  hub.attach('A', old);
  expect(await dispatch([next], {initiator:'agent'})).toEqual({action:'proceed'});
  expect(await dispatch([next], {initiator:'system'})).toEqual({action:'proceed'});
  expect(await dispatch([next], {queuedMessages:[{}]})).toEqual({action:'proceed'});
  expect(await dispatch([next,'missing'])).toEqual({action:'proceed'});
  expect(await current()).toMatchObject({attachment:{conversationId:old}});
});

it('proceeds and keeps transcript text out of the log if attach throws', async () => {
  const {host, seed, dispatch, current} = await setup();
  const log = vi.spyOn(host.bb.log, 'warn');
  vi.spyOn(Hub.prototype, 'attach').mockImplementation(() => {throw new Error('Private passage text');});
  expect(await dispatch([seed('Review')])).toEqual({action:'proceed'});
  expect(await current()).toMatchObject({attachment:null});
  expect(log).toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toContain('Private passage text');
});

it('lists recent conversations and every non-archived room, including expired and unused rooms', async () => {
  const {host, hub, seed, room, json} = await setup();
  const expired = room('Expired', Date.now() - 1);
  const unused = room('Unused');
  hub.archiveRoom(room('Archived').id);
  const first = seed('First sitting','ended','zoom'), latest = seed('Latest sitting','ended','zoom');
  hub.setConversationRoom(first, expired.id);
  hub.setConversationRoom(latest, expired.id);
  expect(await json('communications_recent')).toEqual(await host.harness.behavior.callRpc('conversations.recent', null));
  expect(await json('communications_rooms')).toEqual({rooms:expect.arrayContaining([
    {roomId:expired.id, name:expired.name, joinUrl:expired.joinUrl, expiresAt:expired.expiresAt,
      currentConversation:{conversationId:latest, title:'Latest sitting', captureState:'ended'}},
    {roomId:unused.id, name:unused.name, joinUrl:unused.joinUrl, expiresAt:null, currentConversation:null},
  ])});
  expect((await json('communications_rooms')).rooms).toHaveLength(2);
});

it('validates exactly one target, attaches only its calling thread, and detaches with watch cleanup', async () => {
  const {seed, hub, room, call, json, current, watch} = await setup();
  const conversationId = seed('Review'), roomId = room('Team').id;
  for (const input of [{}, {conversationId, roomId}, {conversationId, threadId:'B'}]) {
    await expect(call('communications_attach', input)).rejects.toThrow(/arguments are invalid/);
  }
  await expect(call('communications_detach', {threadId:'B'})).rejects.toThrow(/arguments are invalid/);
  expect(await json('communications_attach', {roomId}, 'B')).toEqual(await current('B'));
  expect(await current('B')).toMatchObject({attachment:{roomId}});
  expect(await json('communications_attach', {conversationId})).toEqual(await current());
  hub.startWatch('A');
  expect(await json('communications_detach')).toEqual({ok:true});
  expect(await watch()).toEqual({watch:null});
  expect(await current()).toMatchObject({attachment:null});
  expect(await current('B')).toMatchObject({attachment:{roomId}});
});

it('uses the channel wrapper and reports disabled or unavailable Slack channels', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const method = new URL(String(input)).pathname.split('/').at(-1);
    const body = method === 'auth.test' ? {ok:true,team_id:'T1',url:'https://example.slack.com/'} :
      method === 'users.conversations' ? {ok:true,channels:[{id:'C1',name:'team',is_member:true}],response_metadata:{next_cursor:''}} :
      {ok:true,messages:[],response_metadata:{next_cursor:''}};
    return new Response(JSON.stringify(body));
  });
  const {host, call, json} = await setup();
  expect(await call('communications_attach', {channelId:'C1'})).toMatchObject({isError:true});
  await host.harness.behavior.setSettings({slackReadEnabled:true,slackBotToken:'xoxb-test'});
  expect((await host.harness.behavior.runCli(['slack-sync'])).exitCode).toBe(0);
  expect(await call('communications_attach', {channelId:'C2'})).toMatchObject({
    isError:true, content:[{type:'text',text:'Slack channel is not currently available to the bot'}],
  });
  expect(await json('communications_attach', {channelId:'C1'})).toMatchObject({
    attachment:{channelId:'C1',channelTeamId:'T1'}, channel:{name:'team'},
  });
});
