import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const chrome = [
  process.env.CHROME_BIN,
  process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(path => path && existsSync(path));

async function connect(profile) {
  let port;
  for (let i = 0; !port && i < 200; i++) {
    try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!port) await delay(100);
  }
  assert(port, 'Chrome debugging port did not open');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const packet = JSON.parse(event.data);
    const promise = pending.get(packet.id);
    if (!promise) return;
    clearTimeout(promise.timeout);
    pending.delete(packet.id);
    if (packet.error) promise.reject(new Error(packet.error.message));
    else promise.resolve(packet.result);
  });
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error('Timed out: ' + method)); }, 60000);
      pending.set(id, {resolve, reject, timeout});
      socket.send(JSON.stringify({id, method, params}));
    });
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  return {call, evaluate, socket};
}

export async function withChrome(action) {
  assert(chrome, 'Set CHROME_BIN to your installed Chrome/Chromium executable');
  const profile = await mkdtemp(join(tmpdir(), 'recipe-ui-'));
  const browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    '--disable-breakpad', '--disable-crash-reporter', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
    {windowsHide:true, stdio:'ignore'});
  const closed = once(browser, 'exit');
  let client;
  try {
    client = await connect(profile);
    return await action(client);
  } finally {
    if (client) {
      await client.call('Browser.close').catch(() => {});
      client.socket.close();
    }
    if (browser.exitCode === null && !client) browser.kill();
    await closed;
    const actualProfile = await realpath(profile);
    assert(dirname(actualProfile) === await realpath(tmpdir()) && basename(actualProfile).startsWith('recipe-ui-'));
    await rm(actualProfile, {recursive:true, force:true, maxRetries:3, retryDelay:100});
  }
}
