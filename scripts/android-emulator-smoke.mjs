#!/usr/bin/env node
/**
 * AC32-2 Android emulator smoke test (API 34 x86_64, local API at 10.0.2.2:4000).
 *
 * Installs the debug APK, cold-starts com.cardhub.app, verifies the home page
 * renders seeded series within 30 s, opens a series page and verifies cards
 * load, captures two emulator screenshots, and asserts logcat has no FATAL.
 *
 *   node scripts/android-emulator-smoke.mjs <apk-path> <out-dir> [--start-api]
 */
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = 'com.cardhub.app';
const ACTIVITY_NAME = 'com.cardhub.app/.MainActivity';
const CDP_PORT = 9222;
const HOME_TIMEOUT_MS = 30_000;
const SERIES_TIMEOUT_MS = 20_000;

export function parseUnixSocketNames(procNetUnix) {
  const names = [];
  for (const line of procNetUnix.split(/\r?\n/)) {
    const match = /@(webview_devtools_remote_\d+)/.exec(line);
    if (match?.[1]) names.push(match[1]);
  }
  return [...new Set(names)];
}

export function findFatalLogcatLines(logcatText) {
  const fatal = [];
  for (const line of logcatText.split(/\r?\n/)) {
    if (
      /FATAL EXCEPTION/.test(line) ||
      /Fatal signal/.test(line) ||
      /^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+F\//.test(line)
    ) {
      fatal.push(line);
    }
  }
  return fatal;
}

function adb(args, options = {}) {
  return execFileSync('adb', args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function adbRaw(args, options = {}) {
  return execFileSync('adb', args, {
    timeout: options.timeout ?? 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dismissSystemDialogs() {
  try {
    adb(['shell', 'am', 'broadcast', '-a', 'android.intent.action.CLOSE_SYSTEM_DIALOGS']);
  } catch {
    // Ignore on API levels restricting CLOSE_SYSTEM_DIALOGS.
  }
  try {
    const focus = adb(['shell', 'dumpsys', 'window']);
    if (/Application Not Responding|isn't responding/i.test(focus)) {
      adb(['shell', 'input', 'keyevent', 'KEYCODE_ENTER']);
    }
  } catch {
    // Ignore dumpsys errors.
  }
}

function captureScreenshot(filePath) {
  dismissSystemDialogs();
  const png = adbRaw(['exec-out', 'screencap', '-p']);
  writeFileSync(filePath, png);
  return png;
}

async function startLocalApi(outDir) {
  const logStream = createWriteStream(path.join(outDir, 'api.log'));
  const child = spawn(process.execPath, ['apps/cardhub/api/dist/main.js'], {
    env: { ...process.env, NODE_ENV: 'development' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(logStream);
  child.stderr.pipe(logStream);

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Local API exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch('http://127.0.0.1:4000/health');
      if (res.ok) {
        console.info('Local API ready on http://127.0.0.1:4000/health');
        return child;
      }
    } catch {
      // Wait for Nest to finish listening.
    }
    await sleep(500);
  }
  child.kill('SIGTERM');
  throw new Error('Timed out waiting for local API /health on :4000');
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener(
      'error',
      (err) => reject(new Error('CDP WebSocket error: ' + String(err))),
      {
        once: true,
      },
    );
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res?.exceptionDetails) {
      throw new Error('JS exception: ' + JSON.stringify(res.exceptionDetails));
    }
    return res?.result?.value;
  }

  return {
    send,
    evaluate,
    close: () => ws.close(),
  };
}

async function waitForDevToolsSocket(deadlineMs) {
  while (Date.now() < deadlineMs) {
    const pidOut = adb(['shell', 'pidof', PACKAGE_NAME]).trim();
    const pid = pidOut.split(/\s+/)[0];
    if (pid) {
      const unixOut = adb(['shell', 'cat', '/proc/net/unix']);
      const sockets = parseUnixSocketNames(unixOut);
      const expected = 'webview_devtools_remote_' + pid;
      if (sockets.includes(expected)) return expected;
      if (sockets.length > 0) return sockets[0];
    }
    await sleep(500);
  }
  throw new Error('Timed out waiting for WebView DevTools socket');
}

async function waitForPageTarget(deadlineMs) {
  while (Date.now() < deadlineMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // Retry until forwarded socket responds.
    }
    await sleep(500);
  }
  throw new Error('Timed out waiting for CDP page target');
}

async function main() {
  const args = process.argv.slice(2);
  const startApi = args.includes('--start-api');
  const positional = args.filter((a) => !a.startsWith('--'));
  const [apkPath, outDir] = positional;
  if (!apkPath || !outDir) {
    console.error(
      'Usage: node scripts/android-emulator-smoke.mjs <apk-path> <out-dir> [--start-api]',
    );
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });
  let cdp = null;
  let forwarded = false;
  let apiChild = null;

  try {
    if (startApi) {
      apiChild = await startLocalApi(outDir);
    }

    adb(['wait-for-device']);
    adb(['logcat', '-c']);
    console.info('Installing APK:', apkPath);
    adb(['install', '-r', apkPath], { timeout: 120_000 });

    const startedAt = Date.now();
    const homeDeadline = startedAt + HOME_TIMEOUT_MS;
    console.info('Cold-starting', ACTIVITY_NAME);
    adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY_NAME]);

    const socketName = await waitForDevToolsSocket(homeDeadline);
    console.info('Found WebView DevTools socket:', socketName);
    adb(['forward', `tcp:${CDP_PORT}`, `localabstract:${socketName}`]);
    forwarded = true;

    const wsUrl = await waitForPageTarget(homeDeadline);
    cdp = await connectCdp(wsUrl);
    await cdp.send('Runtime.enable');

    let homeState = null;
    let homeReadyMs = -1;
    while (Date.now() < homeDeadline) {
      homeState = await cdp.evaluate(`(() => {
        const links = Array.from(document.querySelectorAll('a[href^="/series/"]'));
        return {
          href: window.location.href,
          seriesCount: links.length,
          firstSeriesHref: links[0]?.getAttribute('href') ?? null,
          textSample: (document.body?.innerText ?? '').slice(0, 300),
        };
      })()`);
      if (homeState && homeState.seriesCount > 0) {
        homeReadyMs = Date.now() - startedAt;
        break;
      }
      await sleep(500);
    }

    if (homeReadyMs < 0 || homeReadyMs > HOME_TIMEOUT_MS) {
      throw new Error(
        'Home page did not load seeded series within 30 s. Last state: ' +
          JSON.stringify(homeState),
      );
    }
    console.info(`Home page ready in ${homeReadyMs} ms (${homeState.seriesCount} series links)`);
    await sleep(1000);
    const homePng = captureScreenshot(path.join(outDir, '01-home.png'));

    const clickedHref = await cdp.evaluate(`(() => {
      const link = document.querySelector('a[href^="/series/"]');
      if (!link) return null;
      const href = link.getAttribute('href');
      link.click();
      return href;
    })()`);
    if (!clickedHref) throw new Error('Could not find a series link to click on home page');
    console.info('Opened series link:', clickedHref);

    const seriesDeadline = Date.now() + SERIES_TIMEOUT_MS;
    let seriesState = null;
    while (Date.now() < seriesDeadline) {
      seriesState = await cdp.evaluate(`(() => {
        const cards = Array.from(document.querySelectorAll('a[href^="/cards/"]'));
        return {
          pathname: window.location.pathname,
          cardCount: cards.length,
          textSample: (document.body?.innerText ?? '').slice(0, 300),
        };
      })()`);
      if (seriesState && seriesState.pathname.startsWith('/series/') && seriesState.cardCount > 0) {
        break;
      }
      await sleep(500);
    }

    if (!seriesState || !seriesState.pathname.startsWith('/series/') || seriesState.cardCount < 1) {
      throw new Error(
        'Series page did not load cards within 20 s. Last state: ' + JSON.stringify(seriesState),
      );
    }
    console.info(`Series page ${seriesState.pathname} loaded ${seriesState.cardCount} cards`);
    await sleep(1000);
    const seriesPng = captureScreenshot(path.join(outDir, '02-series.png'));
    if (homePng.equals(seriesPng)) {
      throw new Error('02-series.png is byte-identical to 01-home.png; UI surface did not update');
    }

    const logcatText = adb(['logcat', '-d', '-v', 'time']);
    writeFileSync(path.join(outDir, 'logcat.txt'), logcatText, 'utf8');
    const fatalLines = findFatalLogcatLines(logcatText);

    const interestingLines = logcatText
      .split(/\r?\n/)
      .filter((line) =>
        /com\.cardhub\.app|chromium|Tauri|AndroidRuntime|ActivityTaskManager/i.test(line),
      )
      .slice(-80);
    const excerpt =
      [
        `# AC32-2 Android emulator logcat excerpt (FATAL lines: ${fatalLines.length})`,
        ...interestingLines,
      ].join('\n') + '\n';
    writeFileSync(path.join(outDir, 'logcat-excerpt.txt'), excerpt, 'utf8');

    const summary = {
      homeReadyMs,
      homeSeriesLinks: homeState.seriesCount,
      seriesPath: seriesState.pathname,
      seriesCardLinks: seriesState.cardCount,
      fatalCount: fatalLines.length,
    };
    writeFileSync(
      path.join(outDir, 'smoke-summary.json'),
      JSON.stringify(summary, null, 2) + '\n',
      'utf8',
    );
    console.info('Smoke summary:', JSON.stringify(summary));

    if (fatalLines.length > 0) {
      console.error('Found FATAL lines in logcat:\n' + fatalLines.join('\n'));
      process.exit(1);
    }
  } catch (err) {
    try {
      captureScreenshot(path.join(outDir, 'error-screen.png'));
    } catch {
      // Ignore screenshot failure during error handling.
    }
    try {
      const logcatText = adb(['logcat', '-d', '-v', 'time']);
      writeFileSync(path.join(outDir, 'logcat.txt'), logcatText, 'utf8');
    } catch {
      // Ignore logcat failure during error handling.
    }
    console.error(err);
    process.exit(1);
  } finally {
    try {
      cdp?.close();
    } catch {
      // Ignore close error.
    }
    if (forwarded) {
      try {
        adb(['forward', '--remove', `tcp:${CDP_PORT}`]);
      } catch {
        // Ignore remove error.
      }
    }
    if (apiChild && apiChild.exitCode === null) {
      apiChild.kill('SIGTERM');
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
