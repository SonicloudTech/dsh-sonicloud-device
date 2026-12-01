import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacHotkeyAdapter, createWindowsHotkeyAdapter } from '../src/desktop/screenshot-shortcut-worker.mjs';

const binding = { code: 'KeyS', modifiers: ['Control', 'Shift'] };
const alternative = { code: 'KeyJ', modifiers: ['Control', 'Alt'] };
test('Windows原生适配器使用NOREPEAT、事务登记与ID过滤，不吞其他窗口消息', () => {
  const queue = [], registrations = new Map(), events = [], unregistered = [];
  let conflict = false;
  const api = {
    register(window, id, flags, key) { if (conflict) return 0; registrations.set(id, { flags, key }); return 1; },
    unregister(window, id) { unregistered.push(id); registrations.delete(id); return 1; },
    peek(event, window, min, max, remove) {
      assert.deepEqual([window, min, max, remove], [null, 0x312, 0x312, 1]);
      const next = queue.shift(); if (!next) return 0; Object.assign(event, next); return 1;
    }, lastError: () => 1409,
  };
  const adapter = createWindowsHotkeyAdapter({ api, onTrigger: generation => events.push(generation) });
  adapter.set(binding, 1);
  const id = [...registrations.keys()][0];
  assert.equal(registrations.get(id).flags, 0x4006); assert.equal(registrations.get(id).key, 0x53);
  queue.push({ wParam: id - 1 }, { wParam: id }); adapter.poll(); assert.deepEqual(events, [1]);
  conflict = true;
  assert.throws(() => adapter.set(alternative, 2), /shortcut\.conflict/);
  assert.equal(registrations.has(id), true); assert.equal(unregistered.length, 0);
  conflict = false;
  queue.push({ wParam: id }); adapter.set(alternative, 3); adapter.poll();
  assert.deepEqual(events, [1], '更换绑定时丢弃积压事件');
  assert.equal(registrations.size, 1); adapter.close(); assert.equal(registrations.size, 0);
});

test('Windows按前台布局将物理扫描码转换为VK，避免QWERTZ字母错位', () => {
  const seen = [];
  const api = {
    register(window, id, flags, key) { seen.push(key); return 1; }, unregister: () => 1,
    peek: () => 0, lastError: () => 0,
    physicalKey(scanCode) { assert.equal(scanCode, 0x15); return 0x5a; },
  };
  const adapter = createWindowsHotkeyAdapter({ api });
  adapter.set({ code: 'KeyY', modifiers: ['Control', 'Shift'] }, 1);
  assert.deepEqual(seen, [0x5a]); adapter.close();
});

test('macOS仅轮询热键按下与释放，按住不重复触发且所有EventRef均释放', () => {
  const queue = [], refs = new Map(), events = [], released = [];
  let latestId, conflict = false;
  const api = {
    target: () => 'application-target',
    register(key, mods, id, target, options, output) {
      assert.equal(target, 'application-target'); assert.equal(options, 1);
      if (conflict) return -9878;
      latestId = id; output[0] = `ref-${id.id}`; refs.set(output[0], { key, mods, id }); return 0;
    },
    unregister(ref) { refs.delete(ref); return 0; },
    receive(count, types, timeout, pull, output) {
      assert.equal(count, 2); assert.deepEqual(types.map(item => item.eventKind), [5, 6]);
      assert.equal(timeout, 0); assert.equal(pull, 1);
      if (!queue.length) return -9875; output[0] = queue.shift(); return 0;
    },
    kind: event => event.kind,
    parameter(event, name, type, actualType, size, actualSize, output) {
      assert.equal(name, 0x2d2d2d2d); assert.equal(type, 0x686b6964); assert.equal(size, 8);
      Object.assign(output, event.id); return 0;
    }, release: event => released.push(event),
  };
  const adapter = createMacHotkeyAdapter({ api, onTrigger: generation => events.push(generation) });
  adapter.set(binding, 1);
  assert.deepEqual([...refs.values()].map(item => [item.key, item.mods]), [[1, 4608]]);
  const pressed = { kind: 5, id: latestId }, up = { kind: 6, id: latestId };
  queue.push(pressed, pressed, up, pressed); adapter.poll();
  assert.deepEqual(events, [1, 1]); assert.equal(released.length, 4);
  conflict = true; assert.throws(() => adapter.set(alternative, 2), /shortcut\.conflict/); assert.equal(refs.size, 1);
  conflict = false; const oldId = latestId;
  queue.push({ kind: 5, id: oldId }); adapter.set(alternative, 3); adapter.poll();
  queue.push({ kind: 6, id: oldId }, { kind: 5, id: oldId }, { kind: 5, id: latestId }); adapter.poll();
  assert.deepEqual(events, [1, 1, 3]);
  adapter.close(); assert.equal(refs.size, 0);
});

test('Windows真实API加载与登记释放（显式启用，无截图）', {
  skip: process.platform !== 'win32' || process.env.SONICLOUD_SHORTCUT_NATIVE_TEST !== '1',
}, () => {
  const one = createWindowsHotkeyAdapter(), two = createWindowsHotkeyAdapter();
  const probe = { code: 'F10', modifiers: ['Control', 'Alt', 'Shift'] };
  try {
    one.set(probe, 1); one.poll();
    assert.throws(() => two.set(probe, 2), /shortcut\.conflict/);
    one.close(); two.set(probe, 3); two.poll();
  } finally { one.close(); two.close(); }
});
