import { normalizeCategoryBlockStates } from './helpers/normalize-category-block-states.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { planPreset, createPresetAutoInsert, MEMORY_CONTENT, OWNED_BLOCKS_PATH, OTHER_EXTENSION_NOTE } from '../src/common/preset-auto-insert.js';
import { attachPresetStatusFrontend, createPresetStatusReader, PRESET_STATUS_REQUEST } from '../src/common/preset-status.js';
import { start } from '../src/backend.js';
import { fake } from './fake.js';

const block = (id, extra = {}) => ({ id, role: 'system', enabled: true, content: '', marker: null, ...extra });
const preset = (blocks, id = 'p1') => ({ id, provider: 'loom', cache_revision: 0, prompt_order: blocks, metadata: { keep: true }, parameters: { keep: 1 } });
const insert = blocks => {
    const before = structuredClone(blocks);
    const next = planPreset(preset(blocks), { enabled: true, newId: 'new' });
    if (next) {
        assert.deepEqual(next.filter(b => b.id !== 'new'), before, 'saved existing blocks are unchanged');
        const assembled = structuredClone(next);
        const baseline = structuredClone(before);
        normalizeCategoryBlockStates(assembled);
        normalizeCategoryBlockStates(baseline);
        assert.equal(assembled.find(b => b.id === 'new').enabled, true, 'NEW stays enabled after assembly');
        assert.deepEqual(assembled.filter(b => b.id !== 'new'), baseline, 'existing assembly states are unchanged');
    }
    assert.deepEqual(blocks, before, 'planning does not mutate the input');
    return next;
};
const ids = blocks => blocks.map(b => b.id);

test('Loom eligibility accepts either provider or engine and rejects other presets', () => {
    for (const [provider, engine, eligible] of [
        ['loom', undefined, true], ['loom', 'custom', true],
        ['custom', 'loom', true], [undefined, 'loom', true],
        ['custom', 'custom', false], ['custom', undefined, false],
    ]) {
        const row = { ...preset([block('h', { marker: 'chat_history' })]), provider, engine };
        const next = planPreset(row, { enabled: true, newId: 'new' });
        assert.deepEqual(next && ids(next), eligible ? ['new', 'h'] : null);
    }
});

test('placement: directly above Chat History, even after non-system blocks', () => {
    const next = insert([block('a', { role: 'user' }), block('h', { marker: 'chat_history' }), block('z')]);
    assert.deepEqual(ids(next), ['a', 'new', 'h', 'z']);
    assert.equal(next[1].name, '📚 Memory');
    assert.equal(next[1].content, MEMORY_CONTENT);
});
test('Default-like preset keeps Memory, Chat History and Example Messages in their category', () => {
    // Default ships without group; Loom also saves normalized explicit groups.
    for (const group of [undefined, 'persona']) {
        const blocks = [block('s', { group: null }), block('persona', { name: 'Persona and scenario', marker: 'category' }),
            block('description', { group }), block('h', { name: 'Chat History', marker: 'chat_history', group }),
            block('examples', { name: 'Example Messages', group }), block('next-category', { marker: 'category' })];
        const before = structuredClone(blocks);
        const next = insert(blocks);
        assert.deepEqual(ids(next), ['s', 'persona', 'description', 'new', 'h', 'examples', 'next-category']);
        assert.equal(next[3].group, 'persona');
        assert.deepEqual(next.filter(b => b.id !== 'new'), before);
        assert.deepEqual(blocks, before, 'planning leaves the source untouched');
    }
});
test('placement derives group from the preceding category regardless of explicit fields', () => {
    const category = block('cat', { marker: 'category' });
    const cases = [
        [[category, block('h', { marker: 'chat_history', group: null })], 'cat'],
        [[category, block('s', { group: 'cat' }), block('u', { role: 'user', group: 'cat' })], 'cat'],
        [[category, block('s'), block('u', { role: 'user' })], 'cat'],
        [[category, block('s', { group: 'cat' }), block('u', { role: 'user', group: null })], 'cat'],
        [[block('u', { role: 'user', group: 'cat' })], null],
        [[category, block('s', { group: 'cat' })], 'cat'],
        [[category, block('s')], 'cat'],
        [[category], 'cat'],
        [[block('s'), block('off-cat', { marker: 'category', enabled: false })], null],
        [[], null],
    ];
    for (const [blocks, group] of cases) assert.equal(insert(blocks).find(b => b.id === 'new').group, group);
});
test('radio Chat History anchor inserts before the category without changing any existing block', () => {
    for (const group of [undefined, 'radio']) {
        const blocks = [block('previous', { marker: 'category', categoryMode: 'radio' }),
            block('selected', { group: 'previous' }), block('radio', { marker: 'category', categoryMode: 'radio' }),
            block('off', { group, enabled: false }), block('h', { marker: 'chat_history', group }),
            block('off-after', { group, enabled: false }), block('following', { marker: 'category' })];
        const before = structuredClone(blocks);
        const next = insert(blocks);
        assert.deepEqual(ids(next), ['new', 'previous', 'selected', 'radio', 'off', 'h', 'off-after', 'following']);
        assert.equal(next[0].group, null);
        assert.equal(next[0].enabled, true);
        assert.equal(next.find(b => b.id === 'h').enabled, true);
        assert.deepEqual(next.filter(b => b.id !== 'new'), before);
        assert.deepEqual(blocks, before);
    }
});
test('radio fallback moves upward, including append and empty categories', () => {
    for (const group of [undefined, 'radio']) {
        const cat = block('radio', { marker: 'category', categoryMode: 'radio' });
        const cases = [
            [[cat, block('u', { role: 'user', group }), block('off', { enabled: false, group })], ['new', 'radio', 'u', 'off']],
            [[cat, block('s', { group }), block('u', { role: 'user', group })], ['new', 'radio', 's', 'u']],
            [[cat, block('s', { group })], ['new', 'radio', 's']],
            [[cat], ['new', 'radio']],
            [[cat, block('s', { group }), block('u', { role: 'user', group }), block('next', { marker: 'category' })], ['new', 'radio', 's', 'u', 'next']],
            [[cat, block('s', { group }), block('u', { role: 'user', group: null })], ['new', 'radio', 's', 'u']],
        ];
        for (const [blocks, expected] of cases) {
            const before = structuredClone(blocks);
            const next = insert(blocks);
            assert.deepEqual(ids(next), expected);
            assert.equal(next.find(b => b.id === 'new').group, null);
            assert.equal(next.find(b => b.id === 'new').enabled, true);
            assert.deepEqual(next.filter(b => b.id !== 'new'), before);
            assert.deepEqual(blocks, before);
        }
    }
});
test('normal and checkbox categories still insert directly above history in the same group', () => {
    for (const categoryMode of [undefined, null, 'checkbox']) {
        const blocks = [block('cat', { marker: 'category', categoryMode }),
            block('s', { group: 'cat' }), block('h', { marker: 'chat_history', group: 'cat' })];
        const next = insert(blocks);
        assert.deepEqual(ids(next), ['cat', 's', 'new', 'h']);
        assert.equal(next[2].group, 'cat');
        assert.equal(next[2].enabled, true);
        assert.deepEqual(next.filter(b => b.id !== 'new'), blocks);
    }
});
test('placement: end of leading system run, with no extra placement rule', () => {
    assert.deepEqual(ids(insert([block('a'), block('b'), block('u', { role: 'user' }), block('z')])), ['a', 'b', 'new', 'u', 'z']);
    assert.deepEqual(ids(insert([block('a'), block('b')])), ['a', 'b', 'new']);
});
test('placement: very top when the first active block is not system, or preset is empty', () => {
    assert.deepEqual(ids(insert([block('u', { role: 'user' }), block('z')])), ['new', 'u', 'z']);
    assert.deepEqual(ids(insert([])), ['new']);
});
test('disabled blocks and categories are absent for placement and embedded macro detection', () => {
    const blocks = [block('s'), block('off', { enabled: false, role: 'user', content: `before ${MEMORY_CONTENT}` }),
        block('cat', { marker: 'category', enabled: false }), block('h', { marker: 'chat_history', group: 'cat' }),
        block('m', { content: '{{memory}}', group: 'cat' }), block('u', { role: 'user', group: null })];
    const next = insert(blocks);
    assert.deepEqual(ids(next), ['s', 'new', 'off', 'cat', 'h', 'm', 'u']);
    // Explicit group:null exits the disabled category, including our own block.
    assert.equal(insert([block('cat', { marker: 'category', enabled: false }), block('m', { group: null, content: MEMORY_CONTENT })]), null);
});
test('exact macro blocks count as present even when disabled or in a disabled category', () => {
    for (const enabled of [true, false]) {
        assert.equal(insert([block('m', { enabled, content: MEMORY_CONTENT })]), null);
        assert.equal(insert([block('cat', { marker: 'category', enabled: false }),
            block('m', { enabled, group: 'cat', content: MEMORY_CONTENT })]), null);
    }
});
test('a disabled tracked block suppresses insertion even after its content was edited', () => {
    const row = preset([block('ours', { enabled: false, content: 'edited by user' }), block('h', { marker: 'chat_history' })]);
    assert.equal(planPreset(row, { enabled: true, owned: ['ours'], newId: 'new' }), null);
    assert.ok(planPreset(row, { enabled: true, owned: ['missing'], newId: 'new' }), 'untracked disabled text does not suppress insertion');
    for (const content of ['{{memory}}', '{{기억}}', `before ${MEMORY_CONTENT} after`]) {
        assert.ok(insert([block('off', { enabled: false, content })]), 'only enabled embedded or alias macros suppress insertion');
    }
});
test('any enabled macro anywhere suppresses insertion, including category content and aliases', () => {
    for (const macro of ['{{memory_ledger}}', '{{기억}}', '{{memory}}']) {
        assert.equal(insert([block('h', { marker: 'chat_history' }), block('m', { content: `before ${macro} after`, role: 'assistant' })]), null);
        assert.equal(insert([block('cat', { marker: 'category', content: macro })]), null);
    }
});
test('OFF removes all and only recorded IDs whose content is still exactly the inserted macro', () => {
    const blocks = [block('ours', { content: MEMORY_CONTENT }), block('own-disabled', { content: MEMORY_CONTENT, enabled: false }),
        block('manual', { content: MEMORY_CONTENT }), block('edited', { content: ` ${MEMORY_CONTENT}` })];
    assert.deepEqual(ids(planPreset(preset(blocks), { enabled: false, owned: ['ours', 'own-disabled', 'edited'] })), ['manual', 'edited']);
    assert.equal(planPreset({ ...preset([]), provider: 'other' }, { enabled: true, newId: 'new' }), null);
});

function fixture(t, count = 1) {
    const f = fake();
    const rows = new Map(Array.from({ length: count }, (_, i) => [`p${i}`, preset([block('h', { marker: 'chat_history' })], `p${i}`)]));
    const writes = [], reads = [], storageWrites = [];
    const state = { setting: {}, status: { enabled: true, otherEnabled: false, macroRegistered: true }, macro: true, clock: 0, conflict: false, failWrite: false };
    const write = f.api.userStorage.write;
    f.api.userStorage.write = async (...args) => { storageWrites.push(args); return write(...args); };
    f.api.presets = {
        async list({ userId, limit, offset }) {
            reads.push(['list', userId, offset]);
            const all = [...rows.values()];
            return { data: structuredClone(all.slice(offset, offset + limit)), total: all.length };
        },
        async get(id, userId) { reads.push(['get', userId, id]); return structuredClone(rows.get(id)); },
        async update(id, input, userId) {
            assert.ok(userId);
            assert.deepEqual(Object.keys(input).sort(), ['expected_cache_revision', 'prompt_order']);
            const journal = JSON.parse(f.files.get(`${userId}:${OWNED_BLOCKS_PATH}`) || '{"presets":{}}');
            for (const b of input.prompt_order.filter(b => !rows.get(id).prompt_order.some(old => old.id === b.id))) {
                assert.ok(journal.presets[id].includes(b.id), 'ownership is durable before preset write');
            }
            if (state.conflict) {
                state.conflict = false;
                rows.get(id).prompt_order.unshift(block('concurrent', { role: 'user' }));
                rows.get(id).cache_revision++;
            }
            if (state.failWrite) throw Error('write failed');
            if (rows.get(id).cache_revision !== input.expected_cache_revision) throw Object.assign(Error('revision conflict'), { code: 'PRESET_REVISION_CONFLICT' });
            writes.push({ id, input, userId });
            const next = { ...rows.get(id), prompt_order: structuredClone(input.prompt_order), cache_revision: input.expected_cache_revision + 1 };
            rows.set(id, next);
            return structuredClone(next);
        },
    };
    const create = () => createPresetAutoInsert({ api: f.api, settings: async () => state.setting, readStatus: async () => state.status,
        macroRegistered: () => state.macro, now: () => state.clock });
    const service = create();
    t.after(() => service.dispose());
    return { f, rows, writes, reads, storageWrites, state, service, create };
}
test('auto-insert request and block IDs work when the browser UUID API is blocked', async t => {
    t.mock.method(globalThis.crypto, 'randomUUID', () => { throw Error('blocked UUID API'); });
    const x = fixture(t);
    let receive, requestId;
    const status = { enabled: true, otherEnabled: false, macroRegistered: true };
    const reader = createPresetStatusReader({
        onFrontendMessage(fn) { receive = fn; return () => {}; },
        sendToFrontend(msg, userId) {
            requestId = msg.id;
            receive({ type: PRESET_STATUS_REQUEST, id: msg.id, status }, userId);
        },
    });
    t.after(() => reader.dispose());
    assert.deepEqual(await reader.read('u1'), status);
    await x.service.check('u1');
    assert.equal(x.writes.length, 1);
    const inserted = x.rows.get('p0').prompt_order.find(b => b.content === MEMORY_CONTENT);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    assert.match(requestId, uuid);
    assert.match(inserted.id, uuid);
    assert.notEqual(inserted.id, requestId);
});

test('custom-provider Loom-engine presets are discovered, deduplicated, targeted and removed on OFF', async t => {
    const x = fixture(t, 2);
    Object.assign(x.rows.get('p0'), { provider: 'custom', engine: 'loom' });
    Object.assign(x.rows.get('p1'), { provider: 'custom', engine: 'custom' });
    const original = structuredClone(x.rows.get('p0').prompt_order);
    await x.service.check('u1');
    assert.deepEqual(x.writes.map(w => w.id), ['p0']);
    assert.equal(x.rows.get('p0').prompt_order[0].content, MEMORY_CONTENT);
    assert.deepEqual(x.rows.get('p0').prompt_order.slice(1), original);
    await x.service.check('u1', { force: true });
    assert.equal(x.writes.length, 1, 'repeated discovery does not duplicate Memory');

    x.state.setting.presetAutoInsert = false;
    await x.service.check('u1', { force: true });
    assert.deepEqual(x.rows.get('p0').prompt_order, original);
    assert.equal(x.writes.length, 2);

    x.state.setting.presetAutoInsert = true;
    await x.service.check('u1', { ids: ['p0', 'p1'] });
    assert.deepEqual(x.writes.map(w => w.id), ['p0', 'p0', 'p0']);
    assert.equal(x.rows.get('p0').prompt_order[0].content, MEMORY_CONTENT);
    assert.equal(x.rows.get('p0').provider, 'custom');
    assert.equal(x.rows.get('p0').engine, 'loom');
    assert.deepEqual(x.rows.get('p1').prompt_order, original);
});

test('insertion preserves moved blocks and OFF defers while the other extension becomes enabled', async t => {
    const x = fixture(t);
    await x.service.check('u1');
    const row = x.rows.get('p0');
    row.prompt_order.reverse(); row.cache_revision++;
    await x.service.check('u1', { force: true });
    assert.equal(x.writes.length, 1);
    assert.equal(row.prompt_order.at(-1).content, MEMORY_CONTENT);
    x.state.status.otherEnabled = true; x.state.setting.presetAutoInsert = false;
    await x.service.check('u1', { force: true });
    assert.equal(x.writes.length, 1, 'OFF also defers while the other extension is enabled');
    x.state.status.otherEnabled = false;
    await x.service.check('u1', { force: true });
    assert.equal(x.writes.length, 2);
    assert.deepEqual(ids(x.rows.get('p0').prompt_order), ['h']);
});
test('disabled inserted block survives discovery, targeted checks and restart without duplication; OFF removes only ours', async t => {
    const x = fixture(t);
    await x.service.check('u1');
    const row = x.rows.get('p0');
    const ours = row.prompt_order[0];
    ours.enabled = false;
    row.cache_revision++;
    const disabled = structuredClone(row);
    await x.service.check('u1', { force: true });
    await x.service.check('u1', { ids: ['p0'] });
    await x.service.dispose();
    const restarted = x.create(); t.after(() => restarted.dispose());
    await restarted.check('u1');
    assert.equal(x.writes.length, 1);
    assert.deepEqual(x.rows.get('p0'), disabled);
    assert.deepEqual(JSON.parse(x.f.files.get(`u1:${OWNED_BLOCKS_PATH}`)).presets.p0, [ours.id]);

    row.prompt_order.push(block('manual-disabled', { content: MEMORY_CONTENT, enabled: false }));
    x.state.setting.presetAutoInsert = false;
    await restarted.check('u1', { force: true });
    assert.equal(x.writes.length, 2);
    assert.deepEqual(ids(x.rows.get('p0').prompt_order), ['h', 'manual-disabled']);
});
test('deleting our block reinserts it on the next check unless auto-insert is OFF', async t => {
    const x = fixture(t);
    await x.service.check('u1');
    const firstId = x.rows.get('p0').prompt_order[0].id;
    x.rows.get('p0').prompt_order.shift();
    x.rows.get('p0').cache_revision++;
    x.state.clock = 60000;
    await x.service.check('u1');
    const replacement = x.rows.get('p0').prompt_order[0];
    assert.equal(x.writes.length, 2);
    assert.equal(replacement.content, MEMORY_CONTENT);
    assert.notEqual(replacement.id, firstId);
    assert.deepEqual(JSON.parse(x.f.files.get(`u1:${OWNED_BLOCKS_PATH}`)).presets.p0, [replacement.id]);
    x.rows.get('p0').prompt_order.shift();
    x.rows.get('p0').cache_revision++;
    x.state.setting.presetAutoInsert = false;
    await x.service.check('u1', { force: true });
    assert.equal(x.writes.length, 2);
    assert.deepEqual(ids(x.rows.get('p0').prompt_order), ['h']);
});
test('OFF after restart uses per-user durable ownership and preserves modified or manually added blocks', async t => {
    const x = fixture(t, 2);
    await x.service.check('u1');
    x.rows.get('p0').prompt_order.push(block('manual', { content: MEMORY_CONTENT }));
    x.rows.get('p1').prompt_order[0].content += ' edited';
    await x.service.dispose();
    x.state.setting.presetAutoInsert = false;
    const restarted = x.create(); t.after(() => restarted.dispose());
    await restarted.check('u2');
    assert.equal(x.writes.length, 2, 'another user cannot claim our IDs');
    await restarted.check('u1');
    assert.deepEqual(ids(x.rows.get('p0').prompt_order), ['h', 'manual']);
    assert.ok(x.rows.get('p1').prompt_order[0].content.endsWith(' edited'));
});
test('old auto-inject enabled skips both ON and OFF, with the required note', async t => {
    const x = fixture(t);
    x.state.status.otherEnabled = true;
    await x.service.check('u1');
    x.state.setting.presetAutoInsert = false;
    await x.service.check('u1', { force: true });
    assert.equal(x.reads.length, 0); assert.equal(x.writes.length, 0);
    assert.equal(x.service.note('u1'), OTHER_EXTENSION_NOTE);
    x.state.status.otherEnabled = false; x.state.setting.presetAutoInsert = true;
    await x.service.check('u1', { force: true });
    assert.equal(x.writes.length, 1);
});
test('no presets permission is a no-op; later grant works', async t => {
    const x = fixture(t);
    x.f.state.denied.push('presets');
    await x.service.check('u1');
    assert.match(x.service.note('u1'), /권한/);
    assert.equal(x.reads.length, 0); assert.equal(x.storageWrites.length, 0);
    x.f.state.denied.length = 0;
    await x.service.refresh();
    assert.equal(x.writes.length, 1);
});
test('disabled extension, unregistered macro and unknown status never insert', async t => {
    const x = fixture(t);
    for (const status of [null, { enabled: false }, { enabled: true, otherEnabled: false, macroRegistered: false }]) {
        x.state.status = status;
        await x.service.check('u1', { force: true });
    }
    x.state.status = { enabled: true, otherEnabled: false, macroRegistered: true };
    x.state.macro = false; await x.service.check('u1', { force: true });
    assert.equal(x.reads.length, 0); assert.equal(x.writes.length, 0);
    x.state.macro = true; x.state.setting.moduleMemory = false; await x.service.check('u1', { force: true });
    assert.equal(x.writes.length, 1, 'preset setting is independent of runtime memory generation');
});
test('revision conflict replans from fresh data and preserves concurrent edits', async t => {
    const x = fixture(t); x.state.conflict = true;
    await x.service.check('u1');
    assert.equal(x.writes.length, 1);
    assert.equal(x.rows.get('p0').prompt_order[0].id, 'concurrent');
    assert.equal(x.rows.get('p0').cache_revision, 2);
    assert.deepEqual(x.rows.get('p0').metadata, { keep: true });
});
test('pagination precedes writes, ownership writes are batched, checks coalesce to once a minute', async t => {
    const x = fixture(t, 201);
    await Promise.all([x.service.check('u1'), x.service.check('u1'), x.service.check('u1')]);
    assert.deepEqual(x.reads.filter(r => r[0] === 'list').map(r => r[2]), [0, 200]);
    assert.equal(x.writes.length, 201);
    assert.equal(x.storageWrites.length, 2);
    x.state.clock = 59999; await x.service.check('u1');
    assert.equal(x.reads.filter(r => r[0] === 'list').length, 2);
    x.state.clock = 60000; await x.service.check('u1');
    assert.equal(x.writes.length, 201);
    assert.equal(x.reads.filter(r => r[0] === 'list').length, 4);
    assert.equal(x.reads.filter(r => r[0] === 'get').length, 201, 'unchanged presets need no additional detail reads');
    assert.equal(x.f.calls.some(c => c.name.startsWith('chats.')), false);
});
test('unreadable ownership storage prevents preset changes', async t => {
    const x = fixture(t);
    x.f.files.set(`u1:${OWNED_BLOCKS_PATH}`, 'broken JSON');
    await x.service.check('u1');
    assert.equal(x.writes.length, 0);
    assert.equal(x.f.files.get(`u1:${OWNED_BLOCKS_PATH}`), 'broken JSON');
});
test('targeted preset events batch duplicate notifications and failed writes remain removable', async t => {
    const x = fixture(t, 2);
    x.state.failWrite = true;
    await x.service.check('u1');
    assert.equal(x.writes.length, 0);
    x.state.failWrite = false;
    x.service.changed('u1', 'p1'); x.service.changed('u1', 'p1');
    await new Promise(r => setTimeout(r, 300));
    await x.service.check('u1');
    assert.equal(x.writes.length, 1);
    assert.equal(x.writes[0].id, 'p1');
});

test('targeted updates do not postpone the periodic discovery of presets created without events', async t => {
    const x = fixture(t);
    await x.service.check('u1');
    x.state.clock = 59000;
    x.service.changed('u1', 'p0');
    await new Promise(r => setTimeout(r, 300));
    x.rows.set('created', preset([], 'created'));
    x.state.clock = 60000;
    await x.service.check('u1');
    assert.equal(x.writes.length, 2);
    assert.equal(x.writes[1].id, 'created');
});

test('frontend status bridge uses fixed read-only endpoints, sends only flags and correlates user/request', async () => {
    let frontendHandler, backendHandler;
    const urls = [], messages = [];
    const reader = createPresetStatusReader({
        onFrontendMessage(fn) { backendHandler = fn; return () => {}; },
        sendToFrontend(msg) { void frontendHandler(msg); },
    });
    const dispose = attachPresetStatusFrontend({
        onBackendMessage(fn) { frontendHandler = fn; return () => {}; },
        sendToBackend(msg) { messages.push(msg); backendHandler(msg, 'u2'); backendHandler(msg, 'u1'); },
    }, { fetch: async (url, options) => {
        urls.push(url); assert.equal(options.method, 'GET');
        return { ok: true, json: async () => url.endsWith('spindle')
            ? { extensions: [{ identifier: 'anon_memory_lv', enabled: true }, { identifier: 'memory_autoinject_lv', enabled: false }] }
            : { categories: [{ category: 'extension:anon_memory_lv', macros: [{ name: 'memory_ledger' }] }] } };
    } });
    try {
        assert.deepEqual(await reader.read('u1'), { enabled: true, otherEnabled: false, macroRegistered: true });
        assert.deepEqual(urls, ['/api/v1/spindle', '/api/v1/macros']);
        assert.equal(messages[0].type, 'memory-preset-ready');
        assert.equal(messages[1].type, PRESET_STATUS_REQUEST);
        assert.deepEqual(Object.keys(messages[1]).sort(), ['id', 'status', 'type']);
    } finally { dispose(); reader.dispose(); }
});
test('backend wires startup, settings, drawer sync, preset event and default ON persistence', async t => {
    const x = fixture(t);
    const send = x.f.api.sendToFrontend;
    x.f.api.sendToFrontend = (msg, userId) => {
        if (msg.event === PRESET_STATUS_REQUEST) {
            queueMicrotask(() => x.f.frontendHandler({ type: PRESET_STATUS_REQUEST, id: msg.id, status: x.state.status }, userId));
        } else send(msg, userId);
    };
    const stop = start(x.f.api, { store: { debounceMs: 0 } }); t.after(stop);
    assert.ok(x.f.handlers.get('PRESET_CHANGED').size);
    assert.ok(x.f.sent.some(s => s.msg.event === 'memory-preset-connect'));
    x.f.frontendHandler({ type: 'memory-preset-ready' }, 'u1');
    for (let i = 0; i < 100 && !x.writes.length; i++) await new Promise(r => setTimeout(r, 5));
    assert.equal(x.writes.length, 1, 'frontend connection runs startup insertion before settings are opened');
    const current = await x.f.rpc('GET', 'ext/settings');
    assert.equal(current.data.presetAutoInsert, true);
    assert.equal(x.writes.length, 1);
    await x.f.rpc('POST', 'ext/settings', { presetAutoInsert: false });
    assert.deepEqual(ids(x.rows.get('p0').prompt_order), ['h']);
    assert.equal(JSON.parse(x.f.files.get('u1:memory/settings.json')).presetAutoInsert, false);
    await x.f.rpc('POST', 'ext/presets/sync');
    assert.equal(x.writes.length, 2);
});


test('R-A: consecutive radio categories move upward to a normal category or before the topmost radio marker', () => {
    for (const categoryMode of [undefined, 'checkbox', 'radio']) {
        for (const group of [undefined, null, 'r2', 'unrelated']) {
            const blocks = [block('intro'), block('base', { marker: 'category', categoryMode }),
                block('base-choice'), block('r1', { marker: 'category', categoryMode: 'radio' }),
                block('selected'), block('r2', { marker: 'category', categoryMode: 'radio' }),
                block('h', { marker: 'chat_history', group })];
            const next = insert(blocks);
            const index = categoryMode === 'radio' ? 1 : 3;
            assert.deepEqual(next.map(b => b.id), [...blocks.slice(0, index).map(b => b.id), 'new', ...blocks.slice(index).map(b => b.id)]);
            assert.equal(next[index].group, categoryMode === 'radio' ? null : 'base');
            const assembled = structuredClone(next);
            normalizeCategoryBlockStates(assembled);
            for (const id of ['new', 'base-choice', 'selected', 'h']) {
                assert.equal(assembled.find(b => b.id === id).enabled, true, id);
            }
        }
    }
});

for (const worldFirst of [true, false]) {
    test(`radio placement preserves leading blocks and World above Memory when ${worldFirst ? 'World' : 'Memory'} inserts first`, () => {
        for (const selectedEnabled of [true, false]) {
            const blocks = [block('sys0'), block('R', { marker: 'category', categoryMode: 'radio' }),
                block('s', { enabled: selectedEnabled }), block('h', { marker: 'chat_history' })];
            // Simulate World Archive placing World before Memory, or before the radio marker.
            const insertWorld = current => {
                const memoryIndex = current.findIndex(b => b.content === MEMORY_CONTENT);
                const index = memoryIndex < 0 ? current.findIndex(b => b.id === 'R') : memoryIndex;
                return [...current.slice(0, index), block('W', { content: '{{world}}', group: null }), ...current.slice(index)];
            };
            const next = worldFirst ? insert(insertWorld(blocks)) : insertWorld(insert(blocks));
            assert.deepEqual(ids(next), ['sys0', 'W', 'new', 'R', 's', 'h']);
            assert.equal(next.find(b => b.id === 'new').group, null);
            assert.deepEqual(next.filter(b => !['W', 'new'].includes(b.id)), blocks);
            const baseline = structuredClone(blocks);
            const assembled = structuredClone(next);
            normalizeCategoryBlockStates(baseline);
            normalizeCategoryBlockStates(assembled);
            for (const id of ['W', 'new']) assert.equal(assembled.find(b => b.id === id).enabled, true, id);
            assert.deepEqual(assembled.filter(b => !['W', 'new'].includes(b.id)), baseline);
        }
    });
}

test('R-B: radio tail, append and next-category boundaries remain safe after assembly', () => {
    for (const group of [undefined, null, 'radio', 'unrelated']) {
        const radio = block('radio', { marker: 'category', categoryMode: 'radio' });
        for (const tail of [
            [block('u', { role: 'user', enabled: false, group })],
            [block('t', { enabled: false, group })],
            [block('t', { group })],
            [block('t', { enabled: false, group }), block('normal', { marker: 'category' }), block('u', { role: 'user' })],
            [block('t', { group }), block('normal', { marker: 'category' }), block('u', { role: 'user' })],
        ]) {
            const blocks = [radio, block('s', { group }), ...tail];
            const next = insert(blocks);
            const normalIndex = blocks.findIndex(b => b.id === 'normal');
            const index = normalIndex === -1 ? 0 : normalIndex + 1;
            assert.deepEqual(next.map(b => b.id), [...blocks.slice(0, index).map(b => b.id), 'new', ...blocks.slice(index).map(b => b.id)]);
            assert.equal(next[index].group, normalIndex === -1 ? null : 'normal');
            const assembled = structuredClone(next);
            normalizeCategoryBlockStates(assembled);
            assert.equal(assembled.find(b => b.id === 's').enabled, true);
            assert.equal(assembled.find(b => b.id === 'new').enabled, true);
        }
    }
});
