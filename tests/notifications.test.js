// Isolated local tests for js/notifications.js with a mocked API and DOM shim.
// Runs in Node (no browser/test framework required). Tests run SEQUENTIALLY
// because they share a global DOM/api shim.
//
// Scenarios verified:
//  1. Initial unread count appears without clicking the bell.
//  2. Badge disappears at zero.
//  3. Clicking one unread notification changes count 2 -> 1 and redirects.
//  4. Clicking remaining unread notification changes count 1 -> 0 and hides badge.
//  5. Clicking already-read notification does not decrement / no API call.
//  6. API failure preserves badge (not reset to zero).
//  7. Polling auto-refreshes unread count (~5s) while visible.
//  8. Polling pauses when hidden and resumes + immediate refresh on visible.
//  9. Polling pauses when logged out.
// 10. Rapid clicks on same notification are deduped (single API call).
// 11. Mark all as read still works.
'use strict';

const fs = require('fs');
const path = require('path');

const MODULE_PATH = path.join(__dirname, '..', 'js', 'notifications.js');

let realSetTimeout, realClearTimeout;
let timers = [];
let timerIdCounter = 0;
let docListeners = {};
let elements = {};
let document;
let captures = { locationHref: null };

class FakeTokenList {
    constructor() { this._classes = new Set(); }
    add(...c) { c.forEach((x) => this._classes.add(x)); }
    remove(...c) { c.forEach((x) => this._classes.delete(x)); }
    toggle(c, force) {
        if (force === undefined) force = !this._classes.has(c);
        force ? this._classes.add(c) : this._classes.delete(c);
        return force;
    }
    contains(c) { return this._classes.has(c); }
    replace(old, nu) {
        if (!this._classes.has(old)) return false;
        this._classes.delete(old);
        this._classes.add(nu);
        return true;
    }
}

class FakeElement {
    constructor(tag) {
        this.tagName = tag;
        this.children = [];
        this.parentElement = null;
        this.attributes = {};
        this.dataset = {};
        this.classList = new FakeTokenList();
        this.textContent = '';
        this.innerHTML = '';
        this.offsetWidth = 1;
        this.listeners = {};
    }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
    removeAttribute(k) { delete this.attributes[k]; }
    hasAttribute(k) { return k in this.attributes; }
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
    remove() { if (this.parentElement) this.parentElement.removeChild(this); }
    get firstChild() { return this.children[0] || null; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener() {}
    dispatchEvent(ev) { (this.listeners[ev.type] || []).forEach((fn) => fn(ev)); return true; }
    _matches(sel) {
        sel = String(sel);
        if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
        if (sel.startsWith('[') && sel.endsWith(']')) {
            const attr = sel.slice(1, -1);
            return this.hasAttribute(attr);
        }
        return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    querySelector(sel) {
        const stack = [...this.children];
        while (stack.length) {
            const node = stack.shift();
            if (node._matches(sel)) return node;
            stack.push(...node.children);
        }
        return null;
    }
    closest(sel) {
        let node = this;
        while (node) { if (node._matches(sel)) return node; node = node.parentElement; }
        return null;
    }
    click() {
        (this.listeners['click'] || []).forEach((fn) => fn({
            target: this, currentTarget: this,
            preventDefault() {}, stopPropagation() {},
        }));
    }
}

function newDocument() {
    elements = {};
    docListeners = {};
    document = {
        readyState: 'complete',
        visibilityState: 'visible',
        getElementById(id) { return elements[id] || null; },
        createElement() { return new FakeElement('div'); },
        addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
        removeEventListener() {},
        body: new FakeElement('body'),
        documentElement: new FakeElement('html'),
    };
    globalThis.document = document;
}

function register(id, el) { elements[id] = el; }

function installFakeTimer() {
    realSetTimeout = globalThis.setTimeout;
    realClearTimeout = globalThis.clearTimeout;
    timers = []; timerIdCounter = 0;
    globalThis.setTimeout = (fn, ...args) => {
        const id = ++timerIdCounter;
        timers.push({ id, fn: () => fn.apply(null, args.slice(1)) });
        return id;
    };
    globalThis.clearTimeout = (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); };
}
function uninstallFakeTimer() {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
}
function runTimers() {
    const list = timers.splice(0, timers.length);
    for (const t of list) { try { t.fn(); } catch (e) { captures.timerError = e; } }
}
function flushMicrotasks() { return new Promise((res) => realSetTimeout(res, 0)); }

function makeApiMock(opts = {}) {
    let token = opts.token ?? 'abc-token';
    let user = opts.user ?? { role: 'seller' };
    let unreadCount = opts.unreadCount ?? 2;
    const readIds = new Set();
    const calls = [];
    return {
        getToken: () => token,
        setToken: (t) => { token = t; },
        removeToken: () => { token = null; },
        getUser: () => user,
        get: async (endpoint) => {
            calls.push({ method: 'GET', endpoint });
            if (endpoint === '/notifications/unread-count') return { unread_count: unreadCount };
            if (endpoint === '/notifications') return opts.notifications ?? [];
            return {};
        },
        post: async (endpoint, body) => {
            calls.push({ method: 'POST', endpoint, body });
            if (endpoint === '/notifications/read-all') {
                unreadCount = 0;
                return { message: 'All notifications marked as read' };
            }
            const m = endpoint.match(/^\/notifications\/(\d+)\/read$/);
            if (m) {
                const id = m[1];
                if (opts.failMarkRead) throw new Error('mark failed');
                if (readIds.has(id)) return { message: 'Notification marked as read', unread_count: unreadCount };
                readIds.add(id);
                if (unreadCount > 0) unreadCount--;
                return { message: 'Notification marked as read', unread_count: unreadCount };
            }
            return {};
        },
        markNotificationsRead: async () => {
            calls.push({ method: 'markNotificationsRead' });
            unreadCount = 0;
            return { message: 'All notifications marked as read' };
        },
        markNotificationRead: async (id) => {
            calls.push({ method: 'markNotificationRead', id });
            if (opts.failMarkRead) throw new Error('mark failed');
            if (readIds.has(id)) return { message: 'Notification marked as read', unread_count: unreadCount };
            readIds.add(id);
            if (unreadCount > 0) unreadCount--;
            return { message: 'Notification marked as read', unread_count: unreadCount };
        },
        get calls() { return calls; },
        resetCalls() { calls.length = 0; },
        __setUnreadCount: (n) => { unreadCount = n; },
        __setToken: (t) => { token = t; },
        __setUser: (u) => { user = u; },
    };
}

function evalModule() {
    const src = fs.readFileSync(MODULE_PATH, 'utf8');
    const fn = new Function(src);
    fn.call(globalThis);
}

console.log('SCRIPT START');
globalThis.window = globalThis;
const results = [];
function assert(condition, message) {
    results.push({ status: condition ? 'PASS' : 'FAIL', message });
}

function badgeEl() { return document.getElementById('notif-badge'); }
function listEl() { return document.getElementById('notifications-list'); }

const TESTS = [
    // 1. Initial unread count appears without clicking the bell.
    async function testInitialCount() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 3, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        register('notif-badge', new FakeElement('span'));
        register('notifications-list', new FakeElement('div'));
        register('notification-dropdown', new FakeElement('div'));
        register('mark-all-read-btn', new FakeElement('button'));
        evalModule();
        await flushMicrotasks();
        const b = badgeEl();
        assert(b.textContent === '3', 'T1 badge shows 3 on init (got "' + b.textContent + '")');
        assert(!b.classList.contains('hidden'), 'T1 badge is visible');
        uninstallFakeTimer();
    },
    // 2. Badge disappears at zero.
    async function testBadgeZero() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 0, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        register('notif-badge', new FakeElement('span'));
        register('notifications-list', new FakeElement('div'));
        register('notification-dropdown', new FakeElement('div'));
        register('mark-all-read-btn', new FakeElement('button'));
        evalModule();
        await flushMicrotasks();
        const b = badgeEl();
        assert(b.textContent === '0', 'T2 badge text is 0 (got "' + b.textContent + '")');
        assert(b.classList.contains('hidden'), 'T2 badge is hidden at zero');
        uninstallFakeTimer();
    },
    // 3. Click unread notification 2 -> 1.
    async function testClickDecrements() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 2, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        const badge = new FakeElement('span');
        const list = new FakeElement('div');
        const dropdown = new FakeElement('div'); dropdown.classList.add('hidden');
        const markBtn = new FakeElement('button');
        register('notif-badge', badge);
        register('notifications-list', list);
        register('notification-dropdown', dropdown);
        register('mark-all-read-btn', markBtn);
        evalModule();
        await flushMicrotasks();

        const row = new FakeElement('div');
        row.setAttribute('data-order-id', '5');
        row.setAttribute('data-notification-id', '101');
        row.dataset.isRead = 'false';
        row.classList.add('border-b', 'border-indigo-100', 'bg-indigo-50/60');
        const dot = new FakeElement('span'); dot.classList.add('bg-indigo-600');
        row.appendChild(dot);
        list.appendChild(row);

        const event = { target: dot, currentTarget: dot, preventDefault() {}, stopPropagation() {} };
        await list.listeners['click'][0](event);
        await flushMicrotasks();

        assert(api.calls.some((c) => c.method === 'markNotificationRead' && c.id === '101'), 'T3 mark-as-read API called for notification 101');
        assert(badge.textContent === '1', 'T3 badge is 1 after first click (got "' + badge.textContent + '")');
        assert(globalThis.location.href === 'seller-order-detail.html?id=5', 'T3 redirected to seller order detail (got "' + globalThis.location.href + '")');
        uninstallFakeTimer();
    },
    // 4. Click remaining unread 1 -> 0, badge hidden.
    async function testClickToZero() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 1, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        const badge = new FakeElement('span');
        const list = new FakeElement('div');
        const dropdown = new FakeElement('div'); dropdown.classList.add('hidden');
        const markBtn = new FakeElement('button');
        register('notif-badge', badge);
        register('notifications-list', list);
        register('notification-dropdown', dropdown);
        register('mark-all-read-btn', markBtn);
        evalModule();
        await flushMicrotasks();

        const row = new FakeElement('div');
        row.setAttribute('data-order-id', '9');
        row.setAttribute('data-notification-id', '102');
        row.dataset.isRead = 'false';
        row.classList.add('border-b', 'border-indigo-100', 'bg-indigo-50/60');
        row.appendChild(new FakeElement('span'));
        list.appendChild(row);

        const event = { target: row.firstChild, currentTarget: row.firstChild, preventDefault() {}, stopPropagation() {} };
        await list.listeners['click'][0](event);
        await flushMicrotasks();

        assert(api.calls.some((c) => c.method === 'markNotificationRead' && c.id === '102'), 'T4 mark-as-read API called for 102');
        assert(badge.textContent === '0', 'T4 badge is 0 after last click (got "' + badge.textContent + '")');
        assert(badge.classList.contains('hidden'), 'T4 badge hidden at zero');
        assert(globalThis.location.href === 'seller-order-detail.html?id=9', 'T4 redirected (got "' + globalThis.location.href + '")');
        uninstallFakeTimer();
    },
    // 5. Clicking already-read notification does not decrement / no API call.
    async function testAlreadyReadNoDecrement() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 1, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        const badge = new FakeElement('span');
        const list = new FakeElement('div');
        const dropdown = new FakeElement('div'); dropdown.classList.add('hidden');
        const markBtn = new FakeElement('button');
        register('notif-badge', badge);
        register('notifications-list', list);
        register('notification-dropdown', dropdown);
        register('mark-all-read-btn', markBtn);
        evalModule();
        await flushMicrotasks();

        const row = new FakeElement('div');
        row.setAttribute('data-order-id', '3');
        row.setAttribute('data-notification-id', '103');
        row.dataset.isRead = 'true';
        row.classList.add('border-b', 'border-gray-100');
        row.appendChild(new FakeElement('span'));
        list.appendChild(row);

        const beforeCalls = api.calls.length;
        const event = { target: row.firstChild, currentTarget: row.firstChild, preventDefault() {}, stopPropagation() {} };
        await list.listeners['click'][0](event);
        await flushMicrotasks();

        assert(api.calls.length === beforeCalls, 'T5 no mark-as-read API call for already-read notification');
        assert(badge.textContent === '1', 'T5 badge stays 1 (got "' + badge.textContent + '")');
        assert(globalThis.location.href === 'seller-order-detail.html?id=3', 'T5 still redirects (got "' + globalThis.location.href + '")');
        uninstallFakeTimer();
    },
    // 6. API failure preserves badge (not reset to zero).
    async function testApiFailurePreservesBadge() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 2, failMarkRead: true });
        globalThis.api = api;
        globalThis.location = { href: '' };
        const badge = new FakeElement('span');
        const list = new FakeElement('div');
        const dropdown = new FakeElement('div'); dropdown.classList.add('hidden');
        const markBtn = new FakeElement('button');
        register('notif-badge', badge);
        register('notifications-list', list);
        register('notification-dropdown', dropdown);
        register('mark-all-read-btn', markBtn);
        evalModule();
        await flushMicrotasks();

        const row = new FakeElement('div');
        row.setAttribute('data-order-id', '7');
        row.setAttribute('data-notification-id', '104');
        row.dataset.isRead = 'false';
        row.classList.add('border-b', 'border-indigo-100', 'bg-indigo-50/60');
        row.appendChild(new FakeElement('span'));
        list.appendChild(row);

        const event = { target: row.firstChild, currentTarget: row.firstChild, preventDefault() {}, stopPropagation() {} };
        await list.listeners['click'][0](event);
        await flushMicrotasks();

        assert(badge.textContent === '2', 'T6 badge preserved at 2 after API failure (got "' + badge.textContent + '")');
        assert(!badge.classList.contains('hidden'), 'T6 badge still visible after failure');
        assert(globalThis.location.href === 'seller-order-detail.html?id=7', 'T6 still redirects on failure (got "' + globalThis.location.href + '")');
        uninstallFakeTimer();
    },
    // 7. Polling auto-refreshes unread count.
    async function testPollingRefreshes() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 2, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        register('notif-badge', new FakeElement('span'));
        register('notifications-list', new FakeElement('div'));
        register('notification-dropdown', new FakeElement('div'));
        register('mark-all-read-btn', new FakeElement('button'));
        evalModule();
        await flushMicrotasks();

        const getCallsBefore = api.calls.filter((c) => c.endpoint === '/notifications/unread-count').length;
        assert(getCallsBefore >= 1, 'T7 initial unread-count fetched');
        assert(timers.length === 1, 'T7 a poll timer is scheduled after init');

        runTimers();
        await flushMicrotasks();
        await flushMicrotasks();

        const getCallsAfter = api.calls.filter((c) => c.endpoint === '/notifications/unread-count').length;
        assert(getCallsAfter > getCallsBefore, 'T7 polling refreshed unread count (calls ' + getCallsBefore + ' -> ' + getCallsAfter + ')');
        assert(timers.length === 1, 'T7 poll timer re-armed after refresh');
        uninstallFakeTimer();
    },
    // 8. Polling pauses when hidden and resumes + immediate refresh on visible.
    async function testVisibilityPauseResume() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 2, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        register('notif-badge', new FakeElement('span'));
        register('notifications-list', new FakeElement('div'));
        register('notification-dropdown', new FakeElement('div'));
        register('mark-all-read-btn', new FakeElement('button'));
        evalModule();
        await flushMicrotasks();

        document.visibilityState = 'hidden';
        const before = api.calls.filter((c) => c.endpoint === '/notifications/unread-count').length;
        docListeners['visibilitychange'][0]({ type: 'visibilitychange' });
        runTimers();
        const afterHidden = api.calls.filter((c) => c.endpoint === '/notifications/unread-count').length;
        assert(afterHidden === before, 'T8 no unread-count calls while hidden (' + before + ' -> ' + afterHidden + ')');
        assert(timers.length === 0, 'T8 poll timer cleared while hidden');

        document.visibilityState = 'visible';
        const beforeShow = api.calls.filter((c) => c.endpoint === '/notifications/unread-count').length;
        docListeners['visibilitychange'][0]({ type: 'visibilitychange' });
        await flushMicrotasks();
        const afterShow = api.calls.filter((c) => c.endpoint === '/notifications/unread-count').length;
        assert(afterShow > beforeShow, 'T8 immediate refresh on visible (' + beforeShow + ' -> ' + afterShow + ')');
        assert(timers.length === 1, 'T8 polling resumed on visible');
        uninstallFakeTimer();
    },
    // 9. Polling pauses when logged out.
    async function testPollingPausesOnLogout() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 2, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        register('notif-badge', new FakeElement('span'));
        register('notifications-list', new FakeElement('div'));
        register('notification-dropdown', new FakeElement('div'));
        register('mark-all-read-btn', new FakeElement('button'));
        evalModule();
        await flushMicrotasks();

        assert(timers.length === 1, 'T9 poll timer scheduled while logged in');
        api.__setToken(null);
        runTimers();
        await flushMicrotasks();
        await flushMicrotasks();
        assert(timers.length === 0, 'T9 poll timer cleared after logout (no re-arm)');
        uninstallFakeTimer();
    },
    // 10. Rapid clicks deduped (single API call).
    async function testRapidClicksDeduped() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 1, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        const badge = new FakeElement('span');
        const list = new FakeElement('div');
        const dropdown = new FakeElement('div'); dropdown.classList.add('hidden');
        const markBtn = new FakeElement('button');
        register('notif-badge', badge);
        register('notifications-list', list);
        register('notification-dropdown', dropdown);
        register('mark-all-read-btn', markBtn);
        evalModule();
        await flushMicrotasks();

        const row = new FakeElement('div');
        row.setAttribute('data-order-id', '1');
        row.setAttribute('data-notification-id', '105');
        row.dataset.isRead = 'false';
        row.classList.add('border-b', 'border-indigo-100', 'bg-indigo-50/60');
        row.appendChild(new FakeElement('span'));
        list.appendChild(row);

        const makeEvent = () => ({ target: row.firstChild, currentTarget: row.firstChild, preventDefault() {}, stopPropagation() {} });
        await list.listeners['click'][0](makeEvent());
        await list.listeners['click'][0](makeEvent());
        await list.listeners['click'][0](makeEvent());
        await flushMicrotasks();

        const markCalls = api.calls.filter((c) => c.method === 'markNotificationRead' && c.id === '105');
        assert(markCalls.length === 1, 'T10 rapid clicks produce exactly one mark-as-read API call (got ' + markCalls.length + ')');
        uninstallFakeTimer();
    },
    // 11. Mark all as read still works.
    async function testMarkAll() {
        newDocument(); installFakeTimer();
        const api = makeApiMock({ unreadCount: 2, notifications: [] });
        globalThis.api = api;
        globalThis.location = { href: '' };
        const badge = new FakeElement('span');
        const list = new FakeElement('div');
        const dropdown = new FakeElement('div');
        const markBtn = new FakeElement('button');
        register('notif-badge', badge);
        register('notifications-list', list);
        register('notification-dropdown', dropdown);
        register('mark-all-read-btn', markBtn);
        evalModule();
        await flushMicrotasks();

        await window.Notifications.markAll();
        await flushMicrotasks();

        assert(api.calls.some((c) => c.method === 'markNotificationsRead'), 'T11 mark-all API called');
        assert(badge.textContent === '0', 'T11 badge is 0 after mark all (got "' + badge.textContent + '")');
        assert(badge.classList.contains('hidden'), 'T11 badge hidden after mark all');
        uninstallFakeTimer();
    },
];

(async function main() {
    for (const test of TESTS) {
        try { await test(); } catch (e) {
            results.push({ status: 'FAIL', message: test.name + ' threw: ' + e.message });
        }
    }
    await new Promise((res) => realSetTimeout(res, 0));
    let pass = 0, fail = 0;
    for (const r of results) {
        console.log((r.status === 'PASS' ? 'PASS' : 'FAIL') + ' - ' + r.message);
        if (r.status === 'PASS') pass++; else fail++;
    }
    console.log('\n' + pass + ' passed, ' + fail + ' failed (' + results.length + ' total)');
    process.exit(fail === 0 ? 0 : 1);
})();
