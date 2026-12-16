import { expect, it } from 'vitest';
import { makeMessageDispatchHookContext } from '@get-bb/plugin-sdk/testing';
import type { MessageDispatchHookContext } from '@get-bb/plugin-sdk';
import { conversationChipIds } from '../src/conversation-mentions';

const chip = (id: string, start: number, pluginId = 'hub') => ({
  start, end: start + 1,
  resource: {kind:'plugin' as const, pluginId, itemId:`communications-conversation:${id}`, label:id},
});

it('selects conversation chips in text order, ignoring built-in mentions and other providers', () => {
  const context = makeMessageDispatchHookContext({input:{blocks:[
    {type:'image', url:'https://example.test/image'},
    {type:'text', text:'abcde', mentions:[
      chip('later', 4), chip('other plugin', 0, 'other'),
      {start:0, end:1, resource:{kind:'thread', threadId:'thread-a', label:'Thread'}},
      {...chip('other provider', 0), resource:{...chip('other provider', 0).resource, itemId:'other:id'}},
      chip('first:bare-id', 2),
    ]},
    {type:'text', text:'f', mentions:[chip('second block', 0)]},
  ]}});
  expect(conversationChipIds(context, 'hub')).toEqual(['first:bare-id','later','second block']);
  expect(conversationChipIds({...context, initiator:'mixed'}, 'hub')).toEqual([]);
  expect(conversationChipIds({...context, initiator:undefined} as unknown as MessageDispatchHookContext, 'hub')).toEqual([]);
  expect(conversationChipIds({...context, queuedMessages:undefined} as unknown as MessageDispatchHookContext, 'hub')).toEqual([]);
  expect(conversationChipIds(makeMessageDispatchHookContext({input:context.input, queuedMessages:[{}]}), 'hub')).toEqual([]);
});
