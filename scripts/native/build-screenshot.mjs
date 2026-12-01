import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, copyFile, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
const options = { qt: 'C:/Qt/5.15.2/msvc2019_64', cmake: 'cmake' };
for (let i = 0; i < args.length; i++) {
  if (!['--source', '--qt', '--cmake'].includes(args[i]) || !args[i + 1])
    throw new Error('用法：node scripts/native/build-screenshot.mjs --source SDK源码目录 [--qt Qt5目录] [--cmake CMake路径]');
  options[args[i].slice(2)] = args[++i];
}
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('此脚本仅构建 Windows x64；macOS 请运行 scripts/native/build-screenshot-macos.mjs');
if (!options.source) throw new Error('请通过 --source 指定原始 ScreenTool 1.3.0 源码（厂商 test 分支 e379887），不修改该目录');
const upstream = resolve(options.source);
const native = join(root, 'native/screenshot');
// macOS 与 Windows 共用 1.3.0 适配版补丁，单一来源维护。
const patch = join(native, 'patches/macos/hide-cloud-actions.patch');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceFiles = JSON.parse(await readFile(join(native, 'patches/upstream-files.json'), 'utf8'));
for (const file of sourceFiles) {
  if (sha256(await readFile(join(upstream, file.path))) !== file.sha256)
    throw new Error(`SDK 源码版本不匹配：${file.path}`);
}
await mkdir(join(root, 'work'), { recursive: true });
const work = await mkdtemp(join(root, 'work/screenshot-helper-'));
const source = join(work, 'source'), build = join(work, 'build');
await mkdir(source);
for (const name of ['CMakeLists.txt', 'helper_main.cpp', 'core', 'ipc', 'client', 'host', 'demo', 'res', 'tests'])
  await cp(join(upstream, name), join(source, name), { recursive: true });
for (const name of ['include', 'windows/x64'])
  await cp(join(upstream, 'pixpin', name), join(source, 'pixpin', name), { recursive: true });
for (const { path } of sourceFiles) {
  const copied = join(source, path);
  await writeFile(copied, (await readFile(copied, 'utf8')).replaceAll('\r\n', '\n'));
}
const run = (file, parameters, extra = {}) => execFileSync(file, parameters, {
  cwd: root, stdio: 'inherit', windowsHide: true, ...extra,
});
const preparedPatch = join(work, 'hide-cloud-actions.patch');
await writeFile(preparedPatch, (await readFile(patch, 'utf8')).replaceAll('\r\n', '\n'));
const applyArgs = ['apply', '--directory', relative(root, source).replaceAll('\\', '/'), preparedPatch];
run('git', [...applyArgs.slice(0, 1), '--check', ...applyArgs.slice(1)]);
run('git', applyArgs);
run(options.cmake, ['-S', source, '-B', build, '-G', 'Visual Studio 17 2022', '-A', 'x64',
  `-DCMAKE_PREFIX_PATH=${resolve(options.qt)}`, '-DENABLE_PIXPIN=ON', '-DSCREENTOOL_BUILD_TESTS=ON']);
run(options.cmake, ['--build', build, '--config', 'Release', '--target', 'screenhelper', 'test_cloud_actions', 'test_helper_config', '--parallel', '4']);
const output = join(build, 'Release');
const env = { ...process.env, QT_QPA_PLATFORM: 'offscreen', PATH: [join(resolve(options.qt), 'bin'), join(native, 'win32-x64'), output, process.env.PATH].join(';') };
const tests = [];
for (const test of ['test_cloud_actions', 'test_helper_config']) {
  const reportPath = join(work, `${test}.txt`);
  run(join(output, `${test}.exe`), ['-o', `${reportPath},txt`], { env });
  const report = await readFile(reportPath, 'utf8');
  const totals = /Totals:\s+(\d+) passed,\s+(\d+) failed,\s+(\d+) skipped/.exec(report);
  if (!totals || Number(totals[2]) !== 0) throw new Error(`原生测试失败：${reportPath}`);
  tests.push({ name: test, passed: Number(totals[1]), failed: Number(totals[2]), skipped: Number(totals[3]) });
  console.log(`${test}: ${totals[0]}`);
}
const target = join(native, 'win32-x64/screenhelper.exe');
await copyFile(join(output, 'screenhelper.exe'), target);
// [I18N-3] 1.3.0 helper 启动自举装载 exe 同目录 i18n/ 的 screentool-i18n/1 JSON，
// 补齐宿主语言中 helper 无内置 .qm 的语种（西/法/德）；与 macOS 构建共用资源。
const i18nFiles = [];
{
  const i18nSource = join(native, 'helper-i18n');
  const i18nTarget = join(native, 'win32-x64/i18n');
  await mkdir(i18nTarget, { recursive: true });
  const names = (await readdir(i18nSource)).filter(name => name.endsWith('.json'));
  for (const name of names) {
    await copyFile(join(i18nSource, name), join(i18nTarget, name));
    i18nFiles.push({ path: `win32-x64/i18n/${name}`, sha256: sha256(await readFile(join(i18nTarget, name))) });
  }
  console.log(`外部翻译目录已并入：${names.join(', ')}`);
}
const manifestPath = join(native, 'SOURCE.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const outputHash = sha256(await readFile(target));
const original = manifest.files.find(file => file.path === 'win32-x64/screenhelper.exe');
manifest.derived = {
  patch: 'patches/macos/hide-cloud-actions.patch', patchSha256: sha256(await readFile(patch)),
  upstreamFiles: 'patches/upstream-files.json',
  upstreamBinarySha256: manifest.derived?.upstreamBinarySha256 ?? original.sha256,
  helperSource: { commit: 'e379887', version: '1.3.0' },
  output: 'win32-x64/screenhelper.exe', outputSha256: outputHash,
  build: 'Windows x64 / Qt 5.15.2 / MSVC 2022 / Release',
  tests,
};
original.sha256 = outputHash;
// 三语目录与二进制同受 SOURCE.json 哈希与发布清单守护（tests/screenshot-assets.test.mjs）。
for (const entry of i18nFiles) {
  const existing = manifest.files.find(file => file.path === entry.path);
  if (existing) existing.sha256 = entry.sha256; else manifest.files.push(entry);
}
manifest.files.sort((a, b) => {
  const left = a.path.toLowerCase(), right = b.path.toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
});
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
await writeFile(join(work, 'build-receipt.json'), JSON.stringify({ source: upstream, work, derived: manifest.derived }, null, 2) + '\n');
console.log(`已构建并替换 ${relative(root, target)}（${outputHash}）；构建记录：${relative(root, join(work, 'build-receipt.json'))}`);
