import assert from 'node:assert/strict';
import test from 'node:test';
import { findFatalLogcatLines, parseUnixSocketNames } from './android-emulator-smoke.mjs';

test('parseUnixSocketNames extracts unique webview devtools socket names', () => {
  const sample = [
    'Num       RefCount Protocol Flags    Type St Inode Path',
    '0000000000000000: 00000002 00000000 00010000 0001 01 12345 @webview_devtools_remote_4321',
    '0000000000000000: 00000002 00000000 00010000 0001 01 12346 @webview_devtools_remote_4321',
    '0000000000000000: 00000002 00000000 00010000 0001 01 12347 @other_socket',
  ].join('\n');
  assert.deepEqual(parseUnixSocketNames(sample), ['webview_devtools_remote_4321']);
});

test('findFatalLogcatLines returns empty array on clean logcat and flags FATAL crashes', () => {
  const clean = [
    '12-18 16:10:01.000 I/ActivityTaskManager( 1000): Displayed com.cardhub.app/.MainActivity: +1s200ms',
    '12-18 16:10:02.000 D/chromium( 4321): [INFO] loaded series',
  ].join('\n');
  assert.deepEqual(findFatalLogcatLines(clean), []);

  const crashed = [
    clean,
    '12-18 16:10:03.000 E/AndroidRuntime( 4321): FATAL EXCEPTION: main',
    '12-18 16:10:03.100 F/libc    ( 4321): Fatal signal 11 (SIGSEGV)',
  ].join('\n');
  assert.equal(findFatalLogcatLines(crashed).length, 2);
});
