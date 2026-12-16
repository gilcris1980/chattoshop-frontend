// Targeted local test for the Android auth bridge in js/api.js.
// Runs in Node with a stubbed window/localStorage. No browser, no deps.
// Tests run SEQUENTIALLY to avoid shared-state races.
'use strict';

const fs = require('fs');
const path = require('path');

globalThis.window = globalThis;
globalThis.location = { href: '' };

const results = [];
function assert(condition, message) {
    results.push({ status: condition ? 'PASS' : 'FAIL', message });
}

let calls = [];
let localStorageStore = {};

function setupBridge(overrides = {}) {
    calls = [];
    const bridge = {
        setAuthToken: overrides.setAuthToken || (async (t) => { calls.push(['setAuthToken', t]); }),
        onLogout: overrides.onLogout || (async () => { calls.push(['onLogout']); }),
    };
    window.ChattoShopAndroid = bridge;
    const storage = {
        _d: {},
        getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
        setItem(k, v) { this._d[k] = String(v); },
        removeItem(k) { delete this._d[k]; },
        clear() { this._d = {}; },
    };
    const sessionStorage = {
        _d: {},
        getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
        setItem(k, v) { this._d[k] = String(v); },
        removeItem(k) { delete this._d[k]; },
        clear() { this._d = {}; },
    };
    globalThis.localStorage = storage;
    globalThis.sessionStorage = sessionStorage;
    globalThis.window = globalThis;
    globalThis.location = { href: '' };
    globalThis.document = { getElementById: () => null };
    delete globalThis.__chattoLoginRedirect;
}

function loadApi() {
    const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'api.js'), 'utf8');
    const moduleSrc = src.replace(/window\.api\s*=\s*api\s*;\s*$/, 'return api;');
    const fn = new Function('window', 'localStorage', 'sessionStorage', moduleSrc);
    return fn(window, localStorage, sessionStorage);
}

async function run() {
    // ---- T1: notifyAuthToken calls bridge setAuthToken with token ----
    {
        setupBridge({ setAuthToken: async (t) => { calls.push(['setAuthToken', t]); } });
        const api = loadApi();
        const secret = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret';
        await api.notifyAuthToken(secret);
        assert(calls.some((c) => c[0] === 'setAuthToken' && c[1] === secret), 'T1 bridge setAuthToken called with token');
    }

    // ---- T2: notifyAuthToken is no-op when bridge absent ----
    {
        setupBridge();
        delete window.ChattoShopAndroid;
        const api = loadApi();
        await api.notifyAuthToken('some-token');
        assert(calls.length === 0, 'T2 no bridge calls when bridge absent');
    }

    // ---- T3: setToken stores token and notifies bridge ----
    {
        setupBridge({ setAuthToken: async (t) => { calls.push(['setAuthToken', t]); } });
        const api = loadApi();
        await api.setToken('tok-abc');
        assert(localStorage.getItem('token') === 'tok-abc', 'T3 token stored');
        assert(calls.some((c) => c[0] === 'setAuthToken' && c[1] === 'tok-abc'), 'T3 setToken notified bridge');
    }

    // ---- T4: notifyLogout awaits bridge promise to completion ----
    {
        let resolved = false;
        setupBridge({ onLogout: async () => { await new Promise((r) => setTimeout(r, 50)); resolved = true; calls.push(['onLogout']); } });
        const api = loadApi();
        await api.notifyLogout();
        assert(resolved, 'T4 bridge onLogout awaited to completion');
        assert(calls.some((c) => c[0] === 'onLogout'), 'T4 onLogout called');
    }

    // ---- T5: notifyLogout proceeds after bounded timeout when bridge promise never settles ----
    {
        setupBridge({ onLogout: () => new Promise(() => {}) }); // never resolves
        const api = loadApi();
        const start = Date.now();
        await api.notifyLogout();
        const elapsed = Date.now() - start;
        assert(elapsed >= 2900 && elapsed <= 6000, 'T5 proceeded after ~3s timeout for never-resolving bridge (elapsed ' + elapsed + 'ms)');
    }

    // ---- T5b: notifyLogout proceeds immediately when bridge returns non-promise ----
    {
        setupBridge({ onLogout: () => { calls.push(['onLogout-nonpromise']); return undefined; } });
        const api = loadApi();
        const start = Date.now();
        await api.notifyLogout();
        const elapsed = Date.now() - start;
        assert(elapsed < 1000, 'T5b proceeded immediately for non-promise bridge (elapsed ' + elapsed + 'ms)');
        assert(calls.some((c) => c[0] === 'onLogout-nonpromise'), 'T5b onLogout still invoked');
    }

    // ---- T6: handleUnauthorized runs notifyLogout before clearing token ----
    {
        let logoutCompleted = false;
        setupBridge({ onLogout: async () => { logoutCompleted = true; calls.push(['onLogout']); } });
        const storage = {
            _d: { token: 'dead-token', user: '{"name":"x"}' },
            getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
            setItem(k, v) { this._d[k] = String(v); },
            removeItem(k) { delete this._d[k]; },
            clear() { this._d = {}; },
        };
        globalThis.localStorage = storage;
        const api = loadApi();
        api.handleUnauthorized();
        await new Promise((r) => setTimeout(r, 0));
        assert(logoutCompleted, 'T6 notifyLogout ran before token cleared');
        assert(localStorage.getItem('token') === null, 'T6 token cleared after logout');
        assert(localStorage.getItem('user') === null, 'T6 user cleared after logout');
    }

    // ---- T7: notifyLogout no-op when bridge absent ----
    {
        setupBridge();
        delete window.ChattoShopAndroid;
        const api = loadApi();
        await api.notifyLogout();
        assert(calls.length === 0, 'T7 no calls when bridge absent for logout');
    }

    // ---- Report ----
    let pass = 0, fail = 0;
    for (const r of results) {
        console.log((r.status === 'PASS' ? 'PASS' : 'FAIL') + ' - ' + r.message);
        if (r.status === 'PASS') pass++; else fail++;
    }
    console.log('\n' + pass + ' passed, ' + fail + ' failed (' + results.length + ' total)');
    process.exit(fail === 0 ? 0 : 1);
}

run();
