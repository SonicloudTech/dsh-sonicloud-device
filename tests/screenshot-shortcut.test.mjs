import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ScreenshotShortcutService } from '../src/desktop/screenshot-shortcut.mjs';
import { normalizeShortcut, bindingFromEvent, formatShortcut, shortcutStateSchema } from '../src/shared/screenshot-shortcut.mjs';
import { message as msg } from '../src/shared/i18n.mjs';
import { MemoryCredentials, until } from './helpers.mjs';

const KEY = 'dsh-asr/screenshot-shortcuts';
const first = { code: 'KeyS', modifiers: ['Control', 'Shift'] };
const second = { code: 'KeyJ', modifiers: ['Control', 'Alt'] };
function fixture({ credentials = new MemoryCredentials(), ...options } = {}) {
  const children = [], messages = [];
  const behavior = { conflict: false, noReady: false, silent: false, ...options.behavior };
  const launch = (...args) => {
    const child = new EventEmitter();
    child.connected = true; child.binding = null; child.generation = 0; child.args = args;
    child.kill = () => { if (child.killed) return; child.killed = true; child.connected = false; child.emit('exit', 0); };
    child.send = (message, callback) => {
      messages.push(message); callback?.();
      if (message.command === 'close') { child.kill(); return; }
      if (behavior.silent) return;
      const conflict = behavior.conflict && message.binding && message.binding.code === 'KeyJ';
      if (!conflict) { child.binding = message.binding; child.generation = message.generation; }
      queueMicrotask(() => child.emit('message', { type: 'reply', requestId: message.requestId,
        ok: !conflict, message: msg('shortcut.conflict') }));
    };
    children.push(child);
    if (!behavior.noReady) queueMicrotask(() => child.emit('message', { type: 'ready' }));
    return child;
  };
  const service = new ScreenshotShortcutService({ credentials, platform: 'win32', arch: 'x64', launch,
    timeoutMs: 50, startTimeoutMs: 50, closeTimeoutMs: 30, retryDelayMs: 10, ...options });
  return { service, credentials, children, messages, behavior };
}

test('截图快捷键使用物理键、平台修饰键并拒绝保留组合', () => {
  assert.deepEqual(normalizeShortcut({ ...first, modifiers: ['Shift', 'Control'] }, 'win32'), first);
  assert.equal(formatShortcut(first, 'win32'), 'Ctrl + Shift + S');
  assert.equal(formatShortcut({ code: 'KeyS', modifiers: ['Shift', 'Meta'] }, 'darwin'), '⇧ ⌘ S');
  assert.equal(formatShortcut(null, 'win32'), '');
  assert.deepEqual(bindingFromEvent({ code: 'KeyA', ctrlKey: true }, 'win32'), { code: 'KeyA', modifiers: ['Control'] });
  for (const binding of [
    { code: 'F12', modifiers: ['Control'] }, { code: 'KeyS', modifiers: ['Shift'] },
    { code: 'KeyS', modifiers: ['Meta'] }, { code: 'KeyS', modifiers: ['Alt', 'Alt'] },
    { code: 'Tab', modifiers: ['Alt'] }, { code: 'Delete', modifiers: ['Control', 'Alt'] },
    { code: 'KeyS', modifiers: ['Control'], extra: true },
  ]) assert.throws(() => normalizeShortcut(binding, 'win32'), /shortcut\.invalid/);
  assert.throws(() => normalizeShortcut({ code: 'Space', modifiers: ['Meta'] }, 'darwin'), /shortcut\.invalid/);
  assert.throws(() => bindingFromEvent({ code: 'KeyS', ctrlKey: true, repeat: true }, 'win32'), /shortcut\.invalid/);
  assert.throws(() => bindingFromEvent({ code: 'KeyS', ctrlKey: true, isComposing: true }, 'win32'), /shortcut\.invalid/);
});

test('无设置时不启动 worker，保存后按平台恢复并可清除', async t => {
  const f = fixture(); t.after(() => f.service.close());
  assert.equal((await f.service.start()).binding, null); assert.equal(f.children.length, 0);
  assert.equal(await f.credentials.readRecord(KEY), undefined);
  let state = await f.service.set(first);
  assert.equal(shortcutStateSchema.parse(state).registered, true);
  assert.equal(f.children.length, 1); assert.equal(f.children[0].args[2].windowsHide, true);
  assert.deepEqual((await f.credentials.readRecord(KEY)).payload.platforms.win32, first);
  await f.service.close();
  const restored = fixture({ credentials: f.credentials }); t.after(() => restored.service.close());
  state = await restored.service.state(); assert.deepEqual(state.binding, first); assert.equal(state.registered, true);
  await restored.service.set(null); assert.equal(restored.children[0].binding, null);
  assert.equal((await restored.service.state()).registered, false);
  const mac = fixture({ credentials: f.credentials, platform: 'darwin', arch: 'arm64' }); t.after(() => mac.service.close());
  assert.equal((await mac.service.state()).binding, null);
  assert.equal(mac.children.length, 0);
});

test('OS冲突保留旧绑定，存储失败回滚原生登记且不覆盖持久配置', async t => {
  const f = fixture(); t.after(() => f.service.close());
  await f.service.set(first); f.behavior.conflict = true;
  await assert.rejects(f.service.set(second), /shortcut\.conflict/);
  assert.deepEqual(f.children[0].binding, first); assert.equal((await f.service.state()).registered, true);
  assert.deepEqual((await f.credentials.readRecord(KEY)).payload.platforms.win32, first);
  f.behavior.conflict = false;
  const modify = f.credentials.modifyRecord.bind(f.credentials);
  f.credentials.modifyRecord = async () => { throw new Error('disk unavailable'); };
  await assert.rejects(f.service.set(second), /shortcut\.saveFailed/);
  assert.deepEqual(f.children[0].binding, first); assert.deepEqual((await f.service.state()).binding, first);
  f.credentials.modifyRecord = modify;
  await f.service.set(second); assert.deepEqual(f.children[0].binding, second);
});

test('未知版本或读取失败不覆写保存值，非支持平台不启动 worker', async t => {
  const f = fixture(); t.after(() => f.service.close());
  f.credentials.records.set(KEY, { kind: 'grant', payload: { version: 9, platforms: {} } });
  assert.match((await f.service.state()).error, /shortcut\.saveFailed/);
  await assert.rejects(f.service.set(first), /shortcut\.saveFailed/);
  assert.equal(f.children.length, 0); assert.equal((await f.credentials.readRecord(KEY)).payload.version, 9);
  const unsupported = fixture({ platform: 'linux' }); t.after(() => unsupported.service.close());
  assert.equal((await unsupported.service.state()).supported, false);
  await assert.rejects(unsupported.service.set(first), /shortcut\.unavailable/);
  assert.equal(unsupported.children.length, 0);
  const intelMac = fixture({ platform: 'darwin', arch: 'x64' }); t.after(() => intelMac.service.close());
  assert.equal((await intelMac.service.state()).supported, false);
});

test('首次读取失败后可重新检查，成功读到未设置时清除旧错误', async t => {
  const f = fixture(); t.after(() => f.service.close());
  const read = f.credentials.readRecord.bind(f.credentials);
  f.credentials.readRecord = async () => { throw new Error('temporarily unavailable'); };
  assert.match((await f.service.state()).error, /shortcut\.saveFailed/);
  f.credentials.readRecord = read;
  const state = await f.service.state();
  assert.equal(state.error, ''); assert.equal(state.binding, null); assert.equal(state.registered, false);
  assert.equal(f.children.length, 0);
});

test('worker退出后恢复保存绑定，旧进程与旧登记事件不触发截图', async t => {
  const f = fixture(); t.after(() => f.service.close());
  let triggers = 0; f.service.on('trigger', () => triggers++);
  await f.service.set(first);
  const old = f.children[0], oldGeneration = old.generation;
  old.emit('message', { type: 'trigger', generation: oldGeneration }); assert.equal(triggers, 1);
  old.kill();
  await until(() => f.children.length === 2 && f.service.registered);
  const fresh = f.children[1];
  assert.deepEqual(fresh.binding, first);
  old.emit('message', { type: 'trigger', generation: oldGeneration });
  fresh.emit('message', { type: 'trigger', generation: oldGeneration }); assert.equal(triggers, 1);
  fresh.emit('message', { type: 'trigger', generation: fresh.generation }); assert.equal(triggers, 2);
  await f.service.close(); fresh.emit('message', { type: 'trigger', generation: fresh.generation }); assert.equal(triggers, 2);
});

test('录入租约临时解除登记，多窗口全部释放后才恢复，恢复默认不影响权限', async t => {
  const f = fixture(); t.after(() => f.service.close());
  await f.service.set(first);
  assert.equal((await f.service.suspend('window-one', true)).registered, false);
  assert.equal(f.children[0].binding, null);
  await f.service.suspend('window-two', true);
  assert.equal((await f.service.suspend('window-one', false)).registered, false);
  const state = await f.service.suspend('window-two', false);
  assert.equal(state.registered, true); assert.deepEqual(state.binding, first);
  assert.deepEqual(f.children[0].binding, first);
  await assert.rejects(f.service.suspend('', true), /shortcut\.invalid/);
});

test('录入期间验冲突后保持未登记，租约过期自动恢复新保存绑定', async t => {
  const f = fixture({ leaseMs: 60 }); t.after(() => f.service.close());
  await f.service.set(first); await f.service.suspend('window', true);
  const before = f.messages.length, saved = await f.service.set(second);
  assert.equal(saved.registered, false); assert.deepEqual(saved.binding, second);
  assert.deepEqual(f.messages.slice(before).filter(item => item.command === 'set').map(item => item.binding), [second, null]);
  assert.equal(f.children[0].binding, null);
  await until(() => f.service.registered);
  assert.deepEqual(f.children[0].binding, second);
});

test('录入期间保存失败保留旧值，恢复时OS冲突显示未登记而非伪成功', async t => {
  const f = fixture(); t.after(() => f.service.close());
  await f.service.set(second); await f.service.suspend('window', true);
  const modify = f.credentials.modifyRecord.bind(f.credentials);
  f.credentials.modifyRecord = async () => { throw new Error('write failed'); };
  await assert.rejects(f.service.set(first), /shortcut\.saveFailed/);
  assert.equal(f.children[0].binding, null); assert.deepEqual((await f.service.state()).binding, second);
  f.credentials.modifyRecord = modify; f.behavior.conflict = true;
  const state = await f.service.suspend('window', false);
  assert.equal(state.registered, false); assert.match(state.error, /shortcut\.conflict/);
  assert.deepEqual(state.binding, second);
});

test('暂停后相同绑定被其他应用占用时，保存也须重新验证OS冲突', async t => {
  const f = fixture(); t.after(() => f.service.close());
  await f.service.set(second); await f.service.suspend('window', true);
  assert.equal(f.children[0].binding, null);
  f.behavior.conflict = true;
  await assert.rejects(f.service.set(second), /shortcut\.conflict/);
  assert.deepEqual((await f.credentials.readRecord(KEY)).payload.platforms.win32, second);
  const released = await f.service.suspend('window', false);
  assert.equal(released.registered, false); assert.match(released.error, /shortcut\.conflict/);
  assert.deepEqual(released.binding, second);
});

test('未设置时取消冲突草稿可再次录入，不残留上一次错误', async t => {
  const f = fixture(); t.after(() => f.service.close());
  await f.service.suspend('window', true); f.behavior.conflict = true;
  await assert.rejects(f.service.set(second), /shortcut\.conflict/);
  const cancelled = await f.service.suspend('window', false);
  assert.equal(cancelled.error, ''); assert.equal(cancelled.binding, null);
  assert.equal((await f.service.suspend('window', true)).error, '');
  f.behavior.conflict = false;
  await f.service.set(first); await f.service.suspend('window', false);
  assert.equal((await f.service.state()).registered, true);
});

test('事务期间不触发快捷键，并发保存串行，close拒绝迟到启动与后续操作', async t => {
  const f = fixture(); t.after(() => f.service.close());
  await Promise.all([f.service.set(first), f.service.set(second)]);
  assert.deepEqual((await f.service.state()).binding, second);
  let finish, triggers = 0;
  f.credentials.modifyRecord = () => new Promise(resolve => { finish = resolve; });
  f.service.on('trigger', () => triggers++);
  const saving = f.service.set(first); await until(() => Boolean(finish));
  f.children[0].emit('message', { type: 'trigger', generation: f.children[0].generation }); assert.equal(triggers, 0);
  finish(); await saving;
  const blocked = fixture({ behavior: { noReady: true }, startTimeoutMs: 200 });
  const pending = blocked.service.set(first);
  await until(() => blocked.children.length === 1);
  const rejected = assert.rejects(pending, /error\.closed/);
  await blocked.service.close(); await rejected;
  blocked.children[0].emit('message', { type: 'ready' });
  assert.equal(await blocked.credentials.readRecord(KEY), undefined);
  await assert.rejects(blocked.service.start(), /error\.closed/);
});
