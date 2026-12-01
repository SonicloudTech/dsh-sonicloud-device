import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Context } from '@deepseek-ai/cordis';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';
import Gateway from '@deepseek-ai/dsh-api-gateway';
import * as plugin from '../src/host/index.mjs';
import { TYPERT } from '../src/shared/remote.mjs';
import { MemoryCredentials, until } from './helpers.mjs';

test('截图快捷键 RPC 仅供所有者，校验绑定并向所有设备视图同步', async () => {
  const ctx = new Context(), shortcut = new EventEmitter(), sdk = new EventEmitter(), screenshot = new EventEmitter();
  const binding = { code: 'KeyS', modifiers: ['Control', 'Shift'] };
  let state = { supported: true, platform: 'win32', binding: null, registered: false, error: '' };
  let started = 0, closed = 0;
  const calls = [], captures = [];
  shortcut.start = async () => { started++; };
  shortcut.state = async () => structuredClone(state);
  shortcut.set = async value => { calls.push(['set', value]); state = { ...state, binding: value, registered: Boolean(value) }; shortcut.emit('change', structuredClone(state)); return state; };
  shortcut.suspend = async (clientId, paused) => { calls.push(['pause', clientId, paused]); return { ...state, registered: !paused && Boolean(state.binding) }; };
  shortcut.close = async () => { closed++; };
  sdk.start = async () => {}; sdk.close = async () => {};
  screenshot.capture = async trigger => { captures.push(trigger); return true; };
  screenshot.close = async () => {};
  ctx.provide('credentials', new MemoryCredentials());
  ctx.provide('remoteAccess', { decide: () => ({ kind: 'deny' }) });
  const life = new AbortController();
  const peer = { id: 'shortcut-owner', ctx, principal: { kind: 'owner' }, signal: life.signal };
  let iterator;
  try {
    await ctx.plugin(TypertRegistry); await ctx.plugin(Gateway, {});
    const fiber = ctx.plugin({ inject: plugin.inject, apply(scope) {
      scope.effect(() => scope.typert.register(TYPERT));
      new plugin.MouseController(scope, {}, { sdk, screenshot, shortcut, desktop: { event() {}, close: async () => {} } });
    } });
    await fiber;
    const call = (method, args = {}, selectedPeer = peer) => ctx.typertGateway.invoke({ namespace: 'asr', method, args, peer: selectedPeer });
    iterator = ctx.sinicloudAsr.watch('settings-view', life.signal)[Symbol.asyncIterator]();
    const nextShortcut = async () => {
      for (let i = 0; i < 4; i++) {
        const event = (await iterator.next()).value;
        if (event.type === 'screenshotShortcut') return event;
      }
      assert.fail('设备视图未收到快捷键状态');
    };
    assert.equal((await iterator.next()).value.type, 'devices');
    assert.deepEqual(await nextShortcut(), { type: 'screenshotShortcut', value: state });
    assert.equal(started, 1);
    assert.deepEqual(await call('screenshotShortcut'), state);
    assert.deepEqual((await call('setScreenshotShortcut', { binding })).binding, binding);
    assert.deepEqual(await nextShortcut(), { type: 'screenshotShortcut', value: state });
    await call('pauseScreenshotShortcut', { clientId: 'settings-view', paused: true });
    await call('pauseScreenshotShortcut', { clientId: 'settings-view', paused: false });
    assert.deepEqual(calls.slice(1), [['pause', 'settings-view', true], ['pause', 'settings-view', false]]);
    for (const method of ['screenshotShortcut', 'setScreenshotShortcut', 'pauseScreenshotShortcut']) {
      const args = method === 'setScreenshotShortcut' ? { binding } : method === 'pauseScreenshotShortcut' ? { clientId: 'settings-view', paused: true } : {};
      await assert.rejects(call(method, args, { ...peer, principal: { kind: 'guest' } }), /access denied/);
    }
    const count = calls.length;
    await assert.rejects(call('setScreenshotShortcut', { binding: { code: 'KeyS', modifiers: ['Injected'], ignored: true } }));
    await assert.rejects(call('pauseScreenshotShortcut', { clientId: 'view', paused: 'true' }));
    assert.equal(calls.length, count);
    shortcut.emit('trigger'); await until(() => captures.length === 1);
    assert.deepEqual(captures, ['hotkey']);
    await call('setScreenshotShortcut', { binding: null });
    assert.equal(state.binding, null);
    life.abort(); await iterator.return(); iterator = undefined;
    await fiber.dispose();
    assert.equal(closed, 1);
    assert.equal(shortcut.listenerCount('trigger'), 0);
    shortcut.emit('trigger'); assert.equal(captures.length, 1);
    assert.equal(ctx.typert.local.get('asr/setScreenshotShortcut'), undefined);
  } finally { life.abort(); await iterator?.return(); await ctx.fiber.dispose(); }
});

test('快捷键触发沿用截图错误通知，插件停用后忽略迟到触发', async () => {
  const ctx = new Context(), sdk = new EventEmitter(), shortcut = new EventEmitter(), screenshot = new EventEmitter();
  sdk.close = async () => {}; shortcut.close = async () => {}; screenshot.close = async () => {};
  screenshot.capture = async () => { throw new Error('screen permission required'); };
  ctx.provide('credentials', new MemoryCredentials());
  let controller;
  try {
    await ctx.plugin(TypertRegistry);
    const fiber = ctx.plugin({ inject: plugin.inject, apply(scope) { controller = new plugin.MouseController(scope, {}, { sdk, screenshot, shortcut }); } });
    await fiber;
    const notices = [];
    controller.manager.clients.add({ push: event => notices.push(event), end() {} });
    shortcut.emit('trigger'); await until(() => notices.length === 1);
    assert.deepEqual(notices[0], { type: 'notice', message: 'screen permission required' });
    await fiber.dispose();
    shortcut.emit('trigger'); await new Promise(resolve => setImmediate(resolve));
    assert.equal(notices.length, 1);
  } finally { await ctx.fiber.dispose(); }
});
