import { uid } from '../shim/marinara.js';
// The worker has no extension-list or macro-catalog API. Ask the authenticated
// frontend for these two fixed, read-only endpoints; transfer only three flags.
export const PRESET_STATUS_REQUEST = 'memory-preset-status';
export function createPresetStatusReader(api, { timeoutMs = 1500 } = {}) {
    const pending = new Map();
    let alive = true;
    const off = api.onFrontendMessage?.((msg, userId) => {
        const p = pending.get(userId);
        if (msg?.type !== PRESET_STATUS_REQUEST || !p || msg.id !== p.id) return;
        p.finish(msg.status);
    });
    return {
        read(userId) {
            if (pending.has(userId)) return pending.get(userId).promise;
            if (!alive || !off) return Promise.resolve(null);
            const id = uid();
            let resolve;
            const promise = new Promise(r => { resolve = r; });
            const finish = value => { clearTimeout(timer); pending.delete(userId); resolve(value); };
            const timer = setTimeout(() => finish(null), timeoutMs);
            pending.set(userId, { id, promise, finish });
            try { api.sendToFrontend({ event: PRESET_STATUS_REQUEST, id }, userId); }
            catch { finish(null); }
            return promise;
        },
        dispose() { alive = false; off?.(); for (const p of pending.values()) p.finish(null); },
    };
}

export function attachPresetStatusFrontend(ctx, { fetch: read = globalThis.fetch, timeoutMs = 1000 } = {}) {
    let alive = true;
    const controllers = new Set();
    const off = ctx.onBackendMessage(async msg => {
        if (msg?.event === 'memory-preset-connect') {
            try { ctx.sendToBackend({ type: 'memory-preset-ready' }); } catch { /* disconnected */ }
            return;
        }
        if (msg?.event !== PRESET_STATUS_REQUEST || typeof msg.id !== 'string') return;
        const controller = new AbortController();
        controllers.add(controller);
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let status = null;
        try {
            const get = async url => {
                const r = await read(url, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
                if (!r.ok) throw Error('status unavailable');
                return r.json();
            };
            const [extensions, catalog] = await Promise.all([get('/api/v1/spindle'), get('/api/v1/macros')]);
            if (!Array.isArray(extensions.extensions) || !Array.isArray(catalog.categories)) throw Error('invalid status');
            status = {
                enabled: extensions.extensions.some(e => e.identifier === 'anon_memory_lv' && e.enabled === true),
                otherEnabled: extensions.extensions.some(e => e.identifier === 'memory_autoinject_lv' && e.enabled === true),
                macroRegistered: catalog.categories.some(c => c.category === 'extension:anon_memory_lv'
                    && c.macros?.some(m => m.name === 'memory_ledger')),
            };
        } catch { /* Unknown state must never authorize preset edits. */ }
        finally { clearTimeout(timer); controllers.delete(controller); }
        if (alive) {
            try { ctx.sendToBackend({ type: PRESET_STATUS_REQUEST, id: msg.id, status }); } catch { /* disconnected */ }
        }
    });
    // Supplies a user identity on first connection and after a frontend reload.
    ctx.sendToBackend({ type: 'memory-preset-ready' });
    return () => { alive = false; off?.(); for (const c of controllers) c.abort(); };
}
