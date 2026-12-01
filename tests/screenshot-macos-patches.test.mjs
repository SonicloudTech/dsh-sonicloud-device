import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { requiredFiles } from '../scripts/ci/policy.mjs';

const native = new URL('../native/screenshot/', import.meta.url);

test('macOS 截图补丁集、源码清单与发布清单一致，Windows 构建输入保持独立', async () => {
  const manifest = JSON.parse(await readFile(new URL('patches/macos/upstream-files.json', native), 'utf8'));
  assert.match(manifest.source.commit, /^[0-9a-f]{7,40}$/);
  assert.match(manifest.source.helperVersion, /^\d+\.\d+\.\d+$/);
  const listed = new Set(manifest.files.map(file => file.path));
  assert.equal(listed.size, manifest.files.length, '源码清单存在重复路径');
  const modified = new Set();
  for (const name of manifest.patches) {
    const path = `patches/macos/${name}`;
    assert.ok(requiredFiles.includes(`native/screenshot/${path}`), `发布清单遗漏 ${path}`);
    const targets = [...(await readFile(new URL(path, native), 'utf8')).matchAll(/^--- a\/(.+)$/gm)].map(match => match[1]);
    assert.ok(targets.length > 0, `${path} 没有补丁目标`);
    for (const target of targets) { assert.ok(listed.has(target), `${path} 修改了清单外的源码 ${target}`); modified.add(target); }
  }
  assert.deepEqual([...listed].filter(file => !modified.has(file)), [], '源码清单包含补丁未修改的文件');
  for (const { sha256 } of manifest.files) assert.match(sha256, /^[0-9a-f]{64}$/);

  const macos = await readFile(new URL('../scripts/native/build-screenshot-macos.mjs', import.meta.url), 'utf8');
  assert.ok(macos.includes("'patches/macos'") && macos.includes('macosSource.patches'), 'macOS 构建脚本未使用 macOS 补丁集');
  const windows = await readFile(new URL('../scripts/native/build-screenshot.mjs', import.meta.url), 'utf8');
  assert.ok(windows.includes("'patches/macos/hide-cloud-actions.patch'") && windows.includes("'patches/upstream-files.json'"), 'Windows 构建须使用与 macOS 同源的 1.3.0 补丁');
  assert.ok(!windows.includes("'patches/hide-cloud-actions.patch'"), 'Windows 构建不应再引用 1.2.2 时期补丁');
});
