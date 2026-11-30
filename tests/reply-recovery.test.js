import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../src/backend.js';
import { fake } from './fake.js';
import { story, waitUntil } from './env.js';

test('backend completion recovers saved replies and swipes with the frontend disconnected and message events missing', async t => {
    const f = fake({ lean: true });
    const stop = start(f.api, { afterReplyMs: 1, store: { debounceMs: 0 } });
    t.after(stop);
    story(f, 'chat-a', 9);
    await f.rpc('POST', 'memory-module/settings', { connection: 'conn-a' });
    await f.rpc('POST', 'memory-module/chats/chat-a/enable');
    const ledger = () => JSON.parse(f.files.get('u1:memory/chats/chat-a.json') || '{}');
    const ended = id => f.emit('GENERATION_ENDED', { generationId: id, chatId: 'chat-a', generationType: 'normal' }, 'u1');
    ended('baseline');
    await waitUntil(() => ledger().processed?.length === 9);
    // No browser RPC or message event can carry the new answer to the extension.
    f.api.sendToFrontend = () => { throw Error('frontend disconnected'); };
    const beforeReads = f.state.messageReads.length;
    const rows = f.addMessages('chat-a', [
        { role: 'user', content: '서아가 다음 약속을 물었다.' },
        { role: 'assistant', content: '"내일 같이 달빛호수 가자, 약속할게." 하루가 웃었다.' },
    ]);
    const last = rows.at(-1);
    ended('saved');
    ended('saved');
    await waitUntil(() => ledger().processed?.at(-1)?.id === rows.at(-2).id);
    assert.ok(!ledger().processed.some(m => m.id === last.id), 'upstream defers the newest reply until it is kept');
    last.content = '"내일 빵집에서 기다릴게, 약속할게." 하루가 대답했다.';
    last.swipe_id = 1;
    ended('swipe');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(!ledger().processed.some(m => m.id === last.id));
    f.addMessages('chat-a', [
        { role: 'user', content: '서아가 고개를 끄덕였다.' },
        { role: 'assistant', content: '하루가 작별 인사를 했다.' },
    ]);
    ended('kept-swipe');
    await waitUntil(() => ledger().processed?.some(m => m.id === last.id));
    const { default: L } = await import('../src/memory/core/ledger.cjs');
    assert.equal(ledger().processed.find(m => m.id === last.id).h, L.hashText(last.content));
    assert.equal(ledger().processed.filter(m => m.id === last.id).length, 1);
    assert.ok(f.state.messageReads.length > beforeReads);
    for (const read of f.state.messageReads.slice(beforeReads)) assert.deepEqual(read, { tail: 30, light: true });
    // Completion with no new saved answer does not send another memory-model request.
    const calls = f.state.modelCalls.length;
    ended('no-saved-reply');
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(f.state.modelCalls.length, calls);
});
