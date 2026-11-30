import test from 'node:test';
import assert from 'node:assert/strict';
import { DeviceController } from '../src/client/controller.mjs';
import { defaultPreferences } from '../src/shared/devices.mjs';
import { tick } from './helpers.mjs';

const binding = { code: 'KeyS', modifiers: ['Control', 'Shift'] };
const state = patch => ({ supported: true, platform: 'win32', binding: null, registered: false, error: '', ...patch });
const ok = value => ({ ok: true, value });

test('快捷键保存冲突保留旧值，迟到的读取不覆盖保存和广播', async () => {
  let finishRead, fail = false;
  const old = state({ binding: { code: 'KeyA', modifiers: ['Control'] }, registered: true });
  const c = new DeviceController({
    screenshotShortcut: () => new Promise(resolve => { finishRead = resolve; }),
    setScreenshotShortcut: async value => fail ? { ok: false, error: { message: 'conflict' } } : ok(state({ binding: value, registered: Boolean(value) })),
  });
  try {
    c.publish({ screenshotShortcut: old });
    const pending = c.refreshScreenshotShortcut(); await tick();
    assert.equal(await c.setScreenshotShortcut(binding), true);
    finishRead(ok(old)); await pending;
    assert.deepEqual(c.state.screenshotShortcut.binding, binding);
    fail = true;
    assert.equal(await c.setScreenshotShortcut(null), false);
    assert.deepEqual(c.state.screenshotShortcut.binding, binding);
    assert.equal(c.state.screenshotShortcutError, 'conflict');
    await c.event({ type: 'screenshotShortcut', value: state() });
    assert.equal(c.state.screenshotShortcut.binding, null);
    await c.event({ type: 'screenshotShortcut', value: { supported: true } });
    assert.equal(c.state.screenshotShortcut.binding, null);
  } finally { c.dispose(); }
});

test('快捷键录入只有暂停确认后启用，失败或格式错误也释放租约', async () => {
  const calls = [];
  let malformed = true;
  const c = new DeviceController({ pauseScreenshotShortcut: async (id, paused) => {
    calls.push({ id, paused });
    return malformed && paused ? ok({ supported: true }) : ok(state());
  } });
  try {
    assert.equal(await c.beginShortcutRecording(), false); await tick();
    assert.equal(c.state.screenshotShortcutRecording, false);
    assert.deepEqual(calls.map(call => call.paused), [true, false]);
    assert.equal(calls[0].id, calls[1].id);
    malformed = false;
    assert.equal(await c.beginShortcutRecording(), true);
    assert.equal(c.state.screenshotShortcutRecording, true);
    assert.equal(await c.beginShortcutRecording(), false);
    assert.notEqual(calls[0].id, calls[2].id);
    await c.endShortcutRecording();
    assert.equal(c.state.screenshotShortcutRecording, false);
    assert.equal(calls.at(-1).paused, false);
  } finally { c.dispose(); }
});

test('旧连接迟到的暂停回包不会释放新录入租约', async () => {
  const calls = []; let finishFirst, finishLateRelease;
  const c = new DeviceController({ pauseScreenshotShortcut: (id, paused) => {
    calls.push({ id, paused });
    if (calls.length === 1) return new Promise(resolve => { finishFirst = resolve; });
    if (calls.length === 3) return new Promise(resolve => { finishLateRelease = resolve; });
    return Promise.resolve(ok(state()));
  } });
  try {
    const first = c.beginShortcutRecording(); await tick();
    const oldId = calls[0].id;
    c.permissionEpoch = 1; await c.endShortcutRecording();
    finishFirst(ok(state())); assert.equal(await first, false); await tick();
    assert.equal(await c.beginShortcutRecording(), true);
    const newId = c.shortcutLease.id;
    assert.notEqual(oldId, newId);
    finishLateRelease(ok(state())); await tick();
    assert.equal(c.shortcutLease.id, newId);
    assert.equal(c.state.screenshotShortcutRecording, true);
    assert.ok(calls.filter(call => !call.paused).every(call => call.id === oldId));
  } finally { await c.endShortcutRecording(); c.dispose(); }
});

test('录入续租失败立即停录，卸载时释放当前租约', async () => {
  const calls = []; let renew = false;
  const c = new DeviceController({ pauseScreenshotShortcut: async (id, paused) => {
    calls.push({ id, paused });
    if (paused && renew) return { ok: false, error: { message: 'lease lost' } };
    return ok(state());
  } });
  assert.equal(await c.beginShortcutRecording(), true);
  renew = true; await c.renewShortcutRecording(c.shortcutLease);
  assert.equal(c.state.screenshotShortcutRecording, false);
  assert.equal(c.state.screenshotShortcutError, 'lease lost');
  assert.equal(calls.at(-1).paused, false);
  renew = false; assert.equal(await c.beginShortcutRecording(), true);
  const id = c.shortcutLease.id; c.dispose(); await tick();
  assert.deepEqual(calls.at(-1), { id, paused: false });
});

test('宿主原生录入保护拒绝时不开窗，关闭和卸载均解除保护', async () => {
  const calls = [], guardCalls = [];
  let denied = true;
  const c = new DeviceController({ pauseScreenshotShortcut: async (id, paused) => { calls.push({ id, paused }); return ok(state()); } });
  c.shortcutInputGuard = async active => { guardCalls.push(active); if (active && denied) throw new Error('input guard denied'); };
  try {
    assert.equal(await c.beginShortcutRecording(), false); await tick();
    assert.equal(c.state.screenshotShortcutRecording, false);
    assert.deepEqual(guardCalls, [true, false]);
    assert.equal(calls.at(-1).paused, false);
    denied = false;
    assert.equal(await c.beginShortcutRecording(), true);
    await c.endShortcutRecording();
    assert.deepEqual(guardCalls, [true, false, true, false]);
    assert.equal(await c.beginShortcutRecording(), true);
    c.dispose(); await tick();
    assert.deepEqual(guardCalls.slice(-2), [true, false]);
  } finally { c.dispose(); }
});

test('关闭期间迟到的宿主保护确认随后解除，不重新启用录入', async () => {
  const guards = []; let finishGuard;
  const c = new DeviceController({ pauseScreenshotShortcut: async () => ok(state()) });
  c.shortcutInputGuard = active => {
    guards.push(active);
    return active ? new Promise(resolve => { finishGuard = resolve; }) : Promise.resolve();
  };
  try {
    const opening = c.beginShortcutRecording(); await tick();
    const closing = c.endShortcutRecording();
    finishGuard(); assert.equal(await opening, false); await closing; await tick();
    assert.equal(c.state.screenshotShortcutRecording, false);
    assert.equal(guards[0], true);
    assert.ok(guards.slice(1).every(active => !active));
  } finally { c.dispose(); }
});

test('恢复默认清除快捷键但不触碰系统授权，清除失败不重置设备', async () => {
  let fail = true, saves = 0;
  const calls = [];
  const c = new DeviceController({
    setScreenshotShortcut: async value => { calls.push(value); return fail ? { ok: false, error: { message: 'save failed' } } : ok(state()); },
    saveDevice: async (sn, revision, preferences) => { saves++; return ok({ revision: revision + 1, preferences, message: 'saved' }); },
  });
  const device = { type: 'smart-mouse', sn: '0001', identityConfirmed: true, revision: 0, preferences: { ...defaultPreferences(), punctuation: false } };
  c.publish({ typingPermissions: { supported: true, accessibility: true }, screenshotPermissions: { supported: true, screenRecording: true, accessibility: true } });
  try {
    assert.equal(await c.resetDeviceAndShortcut(device), false); assert.equal(saves, 0);
    fail = false; assert.equal(await c.resetDeviceAndShortcut(device), true); assert.equal(saves, 1);
    assert.equal(await c.resetDeviceAndShortcut(undefined), true);
    assert.ok(calls.every(value => value === null));
    assert.equal(c.state.typingPermissions.accessibility, true);
    assert.equal(c.state.screenshotPermissions.screenRecording, true);
  } finally { c.dispose(); }
});
