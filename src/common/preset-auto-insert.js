import { uid } from '../shim/marinara.js';
import { createStore } from './store.js';

export const MEMORY_CONTENT = '{{memory_ledger}}';
export const OWNED_BLOCKS_PATH = 'preset-auto-insert.json';
export const OTHER_EXTENSION_NOTE = '자동 주입 확장이 켜져 있어 그쪽이 넣습니다. 이 기능을 쓰려면 그 확장을 끄세요';
const MACRO = /\{\{\s*(?:memory_ledger|기억|memory)\s*\}\}/;

// Category membership in Loom follows the category marker until the next one.
// Also honor explicit group references for saved/imported blocks.
function activeBlocks(blocks) {
    const disabled = new Set(blocks.filter(b => b.marker === 'category' && b.enabled === false).map(b => b.id));
    let category = null;
    return blocks.map((block, index) => {
        if (block.marker === 'category') category = block.id;
        else if (block.group !== undefined && block.group !== category) category = null;
        return { block, index, active: block.enabled !== false && !disabled.has(category) && !disabled.has(block.group) };
    }).filter(b => b.active);
}

// Match LoomBuilder's inferGroupAtIndex: explicit null means ungrouped;
// legacy blocks without group inherit the preceding category marker.
function groupAtIndex(blocks, index) {
    const target = blocks[index];
    if (!target || target.marker === 'category') return null;
    if (target.group !== undefined) return target.group ?? null;
    for (let i = index - 1; i >= 0; i--) {
        if (blocks[i].marker === 'category') return blocks[i].id;
    }
    return null;
}

export function planPreset(preset, { enabled, owned = [], newId }) {
    if ((preset?.provider !== 'loom' && preset?.engine !== 'loom') || !Array.isArray(preset.prompt_order)) return null;
    const blocks = preset.prompt_order;
    if (!enabled) {
        const ids = new Set(owned);
        const next = blocks.filter(b => !(ids.has(b.id) && b.content === MEMORY_CONTENT));
        return next.length === blocks.length ? null : next;
    }
    const ownedIds = new Set(owned);
    // Disabling our block is a user choice, including when its text was edited.
    // An exact macro block also counts as present without ownership or activation.
    if (blocks.some(b => b.content === MEMORY_CONTENT || (b.enabled === false && ownedIds.has(b.id)))) return null;
    const active = activeBlocks(blocks);
    if (active.some(({ block }) => MACRO.test(block.content || ''))) return null;
    const history = active.find(({ block }) => block.marker === 'chat_history');
    let index = history?.index;
    if (index === undefined) {
        index = 0;
        for (const entry of active) {
            if (entry.block.role !== 'system') break;
            index = entry.index + 1;
        }
    }
    // Use the block immediately below the insertion point (Chat History when
    // available); at the end, continue the final block's category.
    const anchorIndex = Math.min(index, blocks.length - 1);
    let group = index === blocks.length && blocks[anchorIndex]?.marker === 'category'
        ? blocks[anchorIndex].id : groupAtIndex(blocks, anchorIndex);
    const radioStart = blocks.findIndex(b => b.id === group && b.marker === 'category' && b.categoryMode === 'radio');
    if (radioStart !== -1) {
        let radioEnd = radioStart + 1;
        while (radioEnd < blocks.length) {
            const next = blocks[radioEnd];
            if (next.marker === 'category' || (next.group !== undefined && next.group !== group)) break;
            radioEnd++;
        }
        // Never split a radio category: Loom normalization would disable one
        // of its enabled children. History placement stays before the category;
        // fallback placement uses the closest boundary (ties go before it).
        if (history) index = radioStart;
        else if (index > radioStart && index < radioEnd) {
            index = index - radioStart <= radioEnd - index ? radioStart : radioEnd;
        }
        // Loom preserves explicit null as ungrouped. At a category boundary it
        // cannot detach remaining children or change the radio selection.
        group = null;
    }
    const block = { id: newId, name: '📚 Memory', content: MEMORY_CONTENT, role: 'system', enabled: true,
        position: 'pre_history', depth: 0, marker: null, isLocked: false, color: null, injectionTrigger: [], group };
    return [...blocks.slice(0, index), block, ...blocks.slice(index)];
}

const conflict = e => e?.code === 'PRESET_REVISION_CONFLICT' || /changed since revision|PRESET_REVISION_CONFLICT/.test(e?.message || '');

export function createPresetAutoInsert({ api, settings, readStatus, macroRegistered, log = () => {}, now = Date.now }) {
    const store = createStore(api, { debounceMs: 0 });
    const users = new Map();
    let alive = true;
    const user = id => {
        if (!users.has(id)) users.set(id, { tail: Promise.resolve(), lastCheck: -Infinity, note: '', timer: null, ids: new Set() });
        return users.get(id);
    };
    const permitted = () => api.permissions?.has?.('presets') === true && !!api.presets?.list && !!api.presets?.get && !!api.presets?.update;
    async function run(userId, ids) {
        const state = user(userId);
        if (!ids) state.lastCheck = now();
        if (!alive) return;
        if (!permitted()) { state.note = '프리셋 권한(presets)을 허용하면 자동으로 넣을 수 있어요.'; return; }
        const status = await readStatus(userId);
        if (status?.otherEnabled === true) { state.note = OTHER_EXTENSION_NOTE; return; }
        if (!status || status.enabled !== true || status.otherEnabled !== false) { state.note = '확장 상태를 확인하지 못해 프리셋 변경을 기다리고 있어요.'; return; }
        const s = await settings(userId);
        const enabled = s.presetAutoInsert !== false;
        if (enabled && (!macroRegistered() || status.macroRegistered !== true)) {
            state.note = '기억 매크로 등록을 확인한 뒤 자동으로 넣어요.'; return;
        }
        state.note = '';
        const saved = await store.getJson(userId, OWNED_BLOCKS_PATH, { version: 1, presets: {} });
        store.guard(userId, OWNED_BLOCKS_PATH);
        if (saved?.version !== 1 || !saved.presets || typeof saved.presets !== 'object' || Array.isArray(saved.presets)
            || Object.values(saved.presets).some(v => !Array.isArray(v) || v.some(id => typeof id !== 'string'))) throw Error('invalid ownership data');
        const owned = structuredClone(saved);
        // Finish pagination before any writes: updates reorder the host's list.
        const candidates = new Map((ids || (enabled ? [] : Object.keys(owned.presets))).map(id => [id, null]));
        if (!ids && enabled) {
            for (let offset = 0; ; offset += 200) {
                const page = await api.presets.list({ userId, limit: 200, offset });
                for (const p of page.data) if (p.provider === 'loom' || p.engine === 'loom') candidates.set(p.id, p);
                if (page.data.length < 200 || offset + page.data.length >= page.total) break;
            }
        }
        const plans = [];
        for (const [id, snapshot] of candidates) {
            // list() already includes blocks. Unchanged presets need no extra
            // get(); only a planned edit gets a fresh revision-safe read.
            if (snapshot && !planPreset(snapshot, { enabled, owned: owned.presets[id], newId: '' })) continue;
            const preset = await api.presets.get(id, userId);
            if (!preset) { delete owned.presets[id]; continue; }
            if (preset && owned.presets[id]) {
                const present = new Set(preset.prompt_order?.map(b => b.id));
                owned.presets[id] = owned.presets[id].filter(id => present.has(id));
                if (!owned.presets[id].length) delete owned.presets[id];
            }
            const newId = uid();
            const next = planPreset(preset, { enabled, owned: owned.presets[id], newId });
            if (!next) continue;
            if (enabled) owned.presets[id] = [...(owned.presets[id] || []), newId];
            plans.push({ id, preset, next, newId });
        }
        // Write-ahead ownership journal, once for the entire batch. If a worker
        // stops after a preset write, OFF can still find and remove its block.
        if (enabled && plans.length) await store.setJson(userId, OWNED_BLOCKS_PATH, owned, { immediate: true });
        let failed = false;
        for (const plan of plans) {
            for (let attempt = 0; attempt < 2; attempt++) {
                if (!alive || !permitted()) return;
                try {
                    if (attempt) {
                        plan.preset = await api.presets.get(plan.id, userId);
                        plan.next = planPreset(plan.preset, { enabled, owned: owned.presets[plan.id], newId: plan.newId });
                    }
                    if (plan.next) await api.presets.update(plan.id, {
                        prompt_order: plan.next, expected_cache_revision: plan.preset.cache_revision ?? 0,
                    }, userId);
                    const present = new Set((plan.next || plan.preset?.prompt_order || []).map(b => b.id));
                    owned.presets[plan.id] = (owned.presets[plan.id] || []).filter(id => present.has(id));
                    if (!owned.presets[plan.id].length) delete owned.presets[plan.id];
                    break;
                } catch (e) {
                    if (conflict(e) && attempt === 0) continue;
                    failed = true;
                    log('프리셋 자동 삽입: 저장하지 못한 프리셋은 다음 확인 때 다시 시도합니다.');
                    break;
                }
            }
        }
        if (plans.length || JSON.stringify(owned) !== JSON.stringify(saved)) await store.setJson(userId, OWNED_BLOCKS_PATH, owned, { immediate: true });
        if (failed) state.note = '일부 프리셋을 저장하지 못했어요. 다음 확인 때 다시 시도해요.';
    }
    function check(userId, { force = false, ids } = {}) {
        if (!alive || typeof userId !== 'string' || !userId) return Promise.resolve();
        const state = user(userId);
        const job = state.tail.then(async () => {
            if (!force && !ids && now() - state.lastCheck < 60000) return;
            try { await run(userId, ids); }
            catch { state.note = '프리셋 자동 삽입을 완료하지 못했어요. 권한과 저장 상태를 확인해 주세요.'; }
        });
        state.tail = job;
        return job;
    }
    function changed(userId, id) {
        if (!alive || !userId || typeof id !== 'string') return;
        const state = user(userId);
        state.ids.add(id);
        if (state.timer) return;
        state.timer = setTimeout(() => {
            state.timer = null;
            const ids = [...state.ids]; state.ids.clear();
            void check(userId, { ids });
        }, 250);
    }
    // Known users only, no user enumeration and no chat reads. Frontend startup
    // supplies the authenticated user; events target only the changed preset.
    const interval = api.presets ? setInterval(() => { for (const id of users.keys()) void check(id); }, 60000) : null;
    interval?.unref?.();
    return {
        check, changed, note: userId => user(userId).note,
        refresh: () => Promise.all([...users.keys()].map(id => check(id, { force: true }))),
        async dispose() {
            alive = false; clearInterval(interval);
            for (const s of users.values()) clearTimeout(s.timer);
            await Promise.all([...users.values()].map(s => s.tail));
        },
    };
}
