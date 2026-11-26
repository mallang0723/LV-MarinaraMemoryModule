// Per-user instances of the pinned upstream service, the router entry for its routes, and the host hooks the
// extension needs around a reply (before: the interceptor, after: GENERATION_ENDED, branch: CHAT_FORKED, message events keep
// the message snapshot current). This file is the only place that knows both sides.
import { createRouter, normalizePath } from '../common/router.js';
import { createUserService } from './upstream.js';
import { running } from './dispatch.js';
import { createHostAdapter } from '../common/host-adapter.js';
import { createTranslatorLink } from './translator.js';
import hideBlocks from './hide-blocks.cjs';
import { createMeter, inRoom } from '../common/meter.js';
import { createWorldLink } from './world-archive.js';

const TRANSLATOR_GLOSSARY_SOURCE = '번역 프리셋·단어장';

export const MEMORY_MARKER = '[Memory: what the characters remember from earlier in this story';
export const RECALL_BUDGET_MS = 6000;
const LV_KEYS = ['moduleMemory', 'autoInject', 'floatingButton', 'presetAutoInsert', 'interceptorBudgetMs', 'window'];   // Lumiverse-only settings kept in the same settings.json

export function sanitize(text, max = 60000) {
    let out = String(text).replace(/\{\{/g, '{​{').replace(/\}\}/g, '}​}');
    if (out.length > max) { const cut = out.lastIndexOf('\n', max); out = out.slice(0, cut > 0 ? cut : max); }
    return out.trim();
}

const replyShim = () => ({ code: 200, payload: undefined, status(n) { this.code = n; return this; }, send(x) { this.payload = x; return x; }, header() { return this; }, get statusCode() { return this.code; } });

export function createManager({ api, log = () => {}, tunables = {}, version = '0', host = createHostAdapter(api, { log }), translator = createTranslatorLink(api, { version, log }), worldLink = createWorldLink({ api, host, log }), afterReplyMs = 1500, debounceMs } = {}) {
    const users = new Map();
    const timers = new Set();

    function build(userId) {
        const env = { ...(tunables.env || {}) };
        env.MEMORY_MODULE_RECALL_TIMEOUT_MS ??= String(tunables.recallBudgetMs ?? RECALL_BUDGET_MS);
        const meter = createMeter({ api, userId, log });
        const u = createUserService({ api, userId, log, env, version, debounceMs, getMessageLimit: () => host.contextMessageLimit(userId), translator, meter });
        /** Model calls made inside fn are counted for this room (src/common/meter.js). */
        const inChat = (chatId, fn) => (chatId ? inRoom.run({ chatId }, fn) : fn());
        const router = createRouter();
        for (const r of u.routes) {
            const pattern = r.path.replace(/^\/api\//, '');
            router.add(r.method, pattern, async ctx => invoke(r, ctx));
        }
        const rendered = new Map();
        const sentGlossary = new Map();
        const settings = () => u.X.settings();
        const chatEnabled = chatId => settings().chats?.[chatId]?.enabled === true;
        const preloadRoom = (chatId, ...more) => u.vfs.preload(...[chatId, ...more].filter(Boolean).flatMap(id => [`chats/${id}.`, `restore-undo/${id}/`]));
        async function invoke(route, ctx) {
            const chatId = ctx.params?.id;
            if (chatId) { await preloadRoom(chatId); await worldLink.ensure(userId, chatId); }   // the 세계관 설정집 mirror (sync reads below); a missing archive costs nothing
            // Deleting remembered rooms is destructive: the screen must say so explicitly (not a guess of the server).
            if (/^memory-module\/orphans(\/|$)/.test(ctx.path) && (route.method === 'DELETE' || /delete-all$/.test(ctx.path)) && ctx.body?.confirm !== true) throw Object.assign(new Error('지울 기억을 확인해야 합니다(confirm: true).'), { status: 400 });
            // The request and reply objects are made per attempt: vfs.run may run the handler again after loading a file it missed,
            // and upstream's guard turns the first attempt's "not loaded" into a 400 that must not outlive a successful retry.
            let reply;
            const out = await inChat(chatId, () => u.run(() => {
                reply = replyShim();
                const req = { params: ctx.params || {}, body: ctx.body || {}, query: ctx.query || {}, method: route.method, raw: { url: '/api/' + ctx.path }, mmTiming: {} };
                return route.handler(req, reply);
            }));
            if (route.method !== 'GET') {
                // A change must not look saved when it is not: wait for the write and report a failure to the screen.
                const saved = await u.vfs.flush();
                if (saved.failed.length) throw Object.assign(new Error(`기억 파일을 저장하지 못했습니다(${saved.failed.join(', ')}): ${saved.errors[0] || ''} 다시 시도해 주세요.`), { status: 500 });
            }
            if (reply.code >= 400) throw Object.assign(new Error(String(out?.error || reply.payload?.error || '요청을 처리하지 못했습니다.')), { status: reply.code });
            return out;
        }
        const inst = {
            userId, u, router, X: u.X, svc: u.svc, meter,
            ready: () => u.vfs.init(),
            settings, chatEnabled, preloadRoom,
            handle: frame => router.handle(frame, userId),
            /** Settings of the extension itself (Lumiverse-only keys) next to the upstream ones, in the same file. */
            lvSettings: () => { const s = settings(); return { moduleMemory: s.moduleMemory !== false, autoInject: s.autoInject !== false, floatingButton: s.floatingButton !== false, presetAutoInsert: s.presetAutoInsert !== false, interceptorBudgetMs: s.interceptorBudgetMs || RECALL_BUDGET_MS, window: s.window || 30 }; },
            saveLvSettings(body) { return u.run(() => { const next = { ...settings() }; for (const k of LV_KEYS) if (k in (body || {})) next[k] = body[k]; u.X.saveSettings(next); return Object.fromEntries(LV_KEYS.filter(k => next[k] !== undefined).map(k => [k, next[k]])); }); },
            /** The room's two tag lists of \"하단 블록 빼고 읽기\" (settings.chats[id].hideBlocks). */
            saveHideBlocks(chatId, body) {
                if (typeof chatId !== 'string' || !/^[\w-]{1,128}$/.test(chatId)) throw Object.assign(new Error('chatId required'), { status: 400 });
                return u.run(() => { const all = settings(); const own = { ...(all.chats?.[chatId] || {}), hideBlocks: { extra: hideBlocks.cleanList(body?.extra), keep: hideBlocks.cleanList(body?.keep) } }; u.X.saveSettings({ ...all, chats: { ...(all.chats || {}), [chatId]: own } }); return own.hideBlocks; });
            },
            /** The memory text for the next reply (called by the interceptor after the sync). */
            async syncBeforeReply(chatId, body) {
                await preloadRoom(chatId);
                await worldLink.ensure(userId, chatId, 1000);
                await inChat(chatId, () => u.run(() => u.X.syncBeforeReply(chatId, body || {})));
                return inst.rendered(chatId);
            },
            async rendered(chatId) {
                await preloadRoom(chatId);
                await worldLink.ensure(userId, chatId, 1000);
                const text = await u.run(() => u.svc.renderLedger(chatId));
                rendered.set(chatId, text || '');
                return text || '';
            },
            /** Sync, from files already in memory (the macro must answer at once). A room not loaded yet gives the last known text. */
            cachedRendered: chatId => { try { const t = running.run(u.owner, () => u.svc.renderLedger(chatId)); if (typeof t === 'string') { rendered.set(chatId, t); return t; } } catch { /* not loaded: last known */ } return rendered.get(chatId); },
            async processChat(chatId, opts) { await preloadRoom(chatId); await worldLink.ensure(userId, chatId, 3000); const r = await inChat(chatId, () => u.run(() => u.svc.processChat(chatId, opts))); await inst.rendered(chatId).catch(() => {}); return r; },
            async inherit(source, target) { await preloadRoom(target, source); return u.run(() => u.X.inheritBranch(source, target)); },
            flush: () => u.vfs.flush(),
            saveFailures: () => { const f = u.vfs.failures(); return [...f.keys()].map(k => k.slice(k.indexOf('memory-module/') + 14)); },
            refreshTail: chatId => u.eng.refreshTail(chatId),
            resetEmbeddings: () => { u.eng.resetEmbeddings(); u.run(() => u.X.clearConnectionsCache?.()); },
            async windowInfo() {
                const limit = await host.contextMessageLimit(userId).catch(() => null);
                const s = inst.lvSettings();
                return limit ? { source: 'lumiverse', limit, label: `루미버스 메시지 제한 ${limit}개를 따릅니다.` } : { source: 'extension', limit: s.window, label: `기억 서재 창 크기 ${s.window}개를 씁니다(루미버스 메시지 제한이 꺼져 있음).` };
            },
            onMessage: (type, payload) => u.eng.onMessage(type, payload),
            /**
             * The translator's published glossary of this chat goes through upstream's own glossary route (same body the screen used to send
             * after reading the translator's storage). Nothing is sent when the translator is absent or incompatible, has published
             * nothing, or the text is the one already sent.
             */
            async syncTranslatorGlossary(chatId) {
                const text = await u.eng.translatorGlossary(chatId);
                if (text == null) return { applied: false };
                if (sentGlossary.get(chatId) === text) return { applied: false, same: true };
                const out = await inst.handle({ method: 'POST', path: `memory-module/chats/${encodeURIComponent(chatId)}/glossary`, body: { glossary: text, source: TRANSLATOR_GLOSSARY_SOURCE } });
                sentGlossary.set(chatId, text);
                return { applied: true, ...out };
            },
        };
        return inst;
    }
    function forUser(userId) {
        if (typeof userId !== 'string' || !userId) throw Object.assign(new Error('userId required'), { status: 401 });
        let inst = users.get(userId);
        if (!inst) { inst = build(userId); users.set(userId, inst); }
        return inst;
    }
    /** Everything under memory-module/ goes to the user's own instance. */
    function mount(router) {
        router.fallback('memory-module/', ({ userId, method, path, query, body }) => forUser(userId).ready().then(() => forUser(userId).handle({ method, path: Object.keys(query || {}).length ? `${path}?${new URLSearchParams(query)}` : path, body: body ?? {} })));
        // The 세계관 tab's requests (/api/world-archive/*) go to the 세계관 설정집 extension when it is installed, else 404 (the tab stays hidden).
        router.fallback('world-archive/', ({ userId, method, path, query, body }) => worldLink.http(userId, { method, path, query, body }));
        return router;
    }
    async function dispose() {
        for (const t of timers) clearTimeout(t);
        for (const inst of users.values()) { try { await inst.flush(); await inst.meter.flush(); } catch { /* reported by flush callers */ } inst.u.dispose(); }
        host.dispose?.();
        translator.dispose();
        worldLink.dispose();
    }
    return { forUser, users, mount, host, translator, worldLink, dispose, timers, afterReplyMs, MEMORY_MARKER, normalizePath, running };
}
