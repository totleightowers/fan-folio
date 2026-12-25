import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { nativeSource } from './native-source.mjs';

test('the Android copy loop streams 11 GiB on a small heap and rejects incomplete backups', t => {
  if (spawnSync('javac', ['-version']).error) { t.skip('JDK unavailable'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'folio-transfer-'));
  try {
    const build = spawnSync('javac', ['-d', dir, 'android/src/org/fanfolio/LibraryTransfer.java',
      'test/java/LibraryTransferCheck.java'], { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync('java', ['-Xmx24m', '-cp', dir, 'org.fanfolio.LibraryTransferCheck'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('picker hands work to a serial worker and native progress lasts through the first frame', () => {
  const code = nativeSource();
  const picker = code.slice(code.indexOf('    void onActivityResult'), code.indexOf('    private void startTransfer'));
  assert.doesNotMatch(picker, /openInputStream|saveDatabaseTo\(|importFrom\(/);
  const transfer = code.slice(code.indexOf('    private void startTransfer'), code.indexOf('    private long documentSize'));
  assert.match(transfer, /showProgress\("Importing[\s\S]*?libraryWorker.execute[\s\S]*?importFrom\(document/);
  assert.match(transfer, /ui.post[\s\S]*?waitForPage\(\)[\s\S]*?web.reload\(\)/);
  assert.match(transfer, /finally\s*\{[^}]*clearStaging\.run\(\)/);
  const page = readFileSync('app/app.js', 'utf8');
  assert.match(page, /requestAnimationFrame\(.*libraryPainted/);
  const view = readFileSync('android/src/org/fanfolio/LibraryProgress.java', 'utf8');
  assert.match(view, /setIndeterminate\(true\)/);
  assert.match(view, /setProgress\([\s\S]*?bytes \/ total/);
  assert.match(view, /timer\.start\(\)/);
});

test('first import verifies, migrates and checkpoints the copy before installing it', () => {
  const code = nativeSource();
  const body = code.slice(code.indexOf('    private void importFrom('), code.indexOf('    private String readAsset('));
  let previous = -1;
  for (const step of ['getUsableSpace()', 'quick_check(1)', 'migrate(check)', 'folio.import-hold',
    'wal_checkpoint(TRUNCATE)', 'target.exists() || !staged.renameTo(target)', 'db = openLibraryFile()']) {
    const index = body.indexOf(step);
    assert.ok(index > previous, step);
    previous = index;
  }
  assert.doesNotMatch(body, /web\.reload|toPage\(|db == null \|\| !databaseFile/);
});

test('Android reports a cancelled Save dialog before dropping empty activity results', () => {
  const code = nativeSource();
  const picker = code.slice(code.indexOf('    void onActivityResult'), code.indexOf('    private void startTransfer'));
  assert.match(picker, /request == SAVE_DATABASE && \(result != Activity.RESULT_OK \|\| data == null \|\| data.getData\(\) == null\)/);
  assert.ok(picker.indexOf('__backupCancelled') > 0);
  assert.ok(picker.indexOf('__backupCancelled') < picker.indexOf('if (result != Activity.RESULT_OK || data == null) return;'));
  assert.match(code, /ActivityNotFoundException \| SecurityException[\s\S]*?__pickerUnavailable/);
});
