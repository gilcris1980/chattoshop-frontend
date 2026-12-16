'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../js/api.js'), 'utf8');
function setup(bridge) {
  global.window = global;
  global.location = { href: '' };
  global.document = { getElementById: () => null };
  const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k,v) => m.set(k,String(v)), removeItem: k => m.delete(k) }; };
  global.localStorage = storage(); global.sessionStorage = storage();
  delete global.__csLogoutResult; delete global.__chattoLoginRedirect;
  global.ChattoShopAndroid = bridge;
  return new Function(source + '\nreturn api;')();
}
(async () => {
  let auth;
  let api = setup({setAuthToken: (...args) => { auth = args; }, onLogout() {}});
  api.setToken('test-token','seller'); assert.deepEqual(auth,['test-token','seller']); assert.equal(localStorage.getItem('token'),'test-token');
  api = setup(undefined); await api.notifyAuthToken('test','customer'); await api.notifyLogout();
  for (const success of [true,false]) {
    let calls = 0;
    api = setup({setAuthToken(){}, onLogout(id){ calls++; setTimeout(() => { window.__csLogoutResult('wrong',true); window.__csLogoutResult(id,success); },30); }});
    localStorage.setItem('token','test');
    const p = api.notifyLogout(); const q = api.notifyLogout(); assert.equal(p,q);
    assert.equal(await p,success); assert.equal(calls,1); assert.equal(window.__csLogoutResult,undefined);
  }
  api = setup({setAuthToken(){},onLogout(){}}); const start=Date.now(); assert.equal(await api.notifyLogout(),false); assert.ok(Date.now()-start>=2900); assert.equal(window.__csLogoutResult,undefined);
  api = setup({setAuthToken(){},onLogout(){throw Error('test');}}); assert.equal(await api.notifyLogout(),false); assert.equal(window.__csLogoutResult,undefined);
  api = setup({setAuthToken(){},onLogout(id){setTimeout(()=>{assert.equal(localStorage.getItem('token'),'test');window.__csLogoutResult(id,true);},30);}});
  localStorage.setItem('token','test'); localStorage.setItem('user','{}'); await api.handleUnauthorized(); assert.equal(localStorage.getItem('token'),null); assert.equal(localStorage.getItem('user'),null);
  console.log('PASS: auth, browser fallback, success/failure callbacks, concurrent logout, timeout, thrown error, unauthorized ordering');
})().catch(e=>{console.error(e);process.exitCode=1;});
