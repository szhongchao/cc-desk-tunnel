// [custom] Opening ccdt on a computer asked for from a phone (electron/custom-phone-ccdt.cjs).
import assert from 'node:assert/strict';
import { X509Certificate, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '@cc-desk-tunnel/protocol';
import { createProxyServer } from '../../server/src/server.ts';
import { defaultCertificate } from '../../server/test/fixtures/web-certificates.ts';
import { createPhoneCcdt } from '../electron/custom-phone-ccdt.cjs';
import { BgServiceManager, openProxyBridge } from '../electron/proxy-bridge.mjs';

const waits = { take: 200, answer: 2000, reply: 60, keep: 300 };
const session = randomUUID();
const name = `ccdt-${session.replaceAll('-', '')}`;
const read = async (manager, tail) => {
  const answer = await manager.handleRequest({ action: 'log', name, tail });
  assert.equal(answer.ok, true);
  return JSON.parse(answer.log);
};
const plain = () => ({ handleRequest: async (request) => ({ ok: true, passed: request.name }) });

test('a phone opens the terminal once and hears how it went', async () => {
  const asked = [];
  const phone = createPhoneCcdt((request) => asked.push(request), waits);
  const manager = phone.attach(plain());
  assert.deepEqual(await read(manager, 1), { status: 'opening' });
  assert.deepEqual(await read(manager, 1), { status: 'opening' });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].sessionId, session);
  assert.equal(phone.take(asked[0].id), true);
  assert.equal(phone.take(asked[0].id), false);
  const waiting = read(manager, 2);
  assert.equal(phone.answer(asked[0].id, { status: 'opened' }), true);
  assert.deepEqual(await waiting, { status: 'opened' });
  assert.deepEqual(await read(manager, 2), { status: 'opened' });
  // Asked again, it opens again.
  await read(manager, 1);
  assert.equal(asked.length, 2);
});

test('a request no window takes is told, and others are left to their owners', async () => {
  const phone = createPhoneCcdt(() => {}, { ...waits, reply: 1000 });
  const manager = phone.attach(plain());
  assert.deepEqual(await read(manager, 1), { status: 'unanswered' });
  assert.equal(phone.take(randomUUID()), undefined);
  assert.equal(phone.answer(randomUUID(), { status: 'opened' }), false);
  for (const request of [
    { action: 'log', name: 'dev-server', tail: 1 },
    { action: 'stop', name },
    { action: 'log', name: 'ccdt-online', tail: 1 },
  ])
    assert.equal((await manager.handleRequest(request)).passed, request.name);
});

test(
  'the service passes it from a browser login to the computer',
  { timeout: 30_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'phone-ccdt-'));
    const token = `phone-ccdt-${randomUUID()}`;
    const deviceId = randomUUID();
    const sshd = createTcpServer((socket) => socket.on('error', () => {}));
    sshd.listen(0, '127.0.0.1');
    await once(sshd, 'listening');
    const server = createProxyServer({
      token,
      dataDir: join(directory, 'server'),
      tls: defaultCertificate,
      claude: { cliPath: process.execPath },
      tunnel: { pairMs: 5000, probe: async () => {} },
    });
    const url = await server.listen(0);
    const manager = new BgServiceManager({
      baseDir: join(directory, 'client'),
      serviceUrl: url,
      skipLoginEnv: true,
    });
    const phone = createPhoneCcdt(({ id, sessionId }) => {
      assert.equal(sessionId, session);
      assert.equal(phone.take(id), true);
      phone.answer(id, { status: 'opened' });
    });
    const sockets = [];
    let bridge;
    t.after(async () => {
      for (const socket of sockets) socket.terminate();
      await bridge?.close();
      await manager.close?.();
      await server.close();
      sshd.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    const connect = async (address, options) => {
      const socket = new WebSocket(address, options);
      sockets.push(socket);
      const messages = [];
      const waiting = new Set();
      socket.on('message', (raw) => {
        messages.push(JSON.parse(raw.toString('utf8')));
        for (const look of waiting) look();
      });
      await once(socket, 'open');
      return {
        send: (value) => socket.send(JSON.stringify(value)),
        until: (test) =>
          new Promise((resolve) => {
            const look = () => {
              const found = messages.find(test);
              if (!found) return;
              waiting.delete(look);
              resolve(found);
            };
            waiting.add(look);
            look();
          }),
      };
    };

    bridge = await openProxyBridge(
      {
        url: `${url.replace('https:', 'wss:')}/ws`,
        fingerprint: new X509Certificate(defaultCertificate.cert).fingerprint256,
        tunnel: true,
      },
      {
        bg: { manager },
        desktop: true,
        startSsh: async (connectionId) => ({
          port: sshd.address().port,
          credentials: {
            type: 'tunnel.credentials',
            connectionId,
            username: 'user',
            privateKey: 'unused-key',
            hostPublicKey: 'ssh-ed25519 AAAAPHONETEST',
            shells: process.platform === 'win32' ? ['pwsh'] : ['bash'],
          },
          close: async () => {},
        }),
      },
    );
    const desktop = await connect(bridge.url);
    desktop.send({ type: 'auth', protocolVersion: PROTOCOL_VERSION, token, deviceName: 'PC' });
    desktop.send({ type: 'device', id: deviceId });
    await desktop.until((message) => message.type === 'ready');
    const enable = randomUUID();
    desktop.send({ type: 'web.settings.update', requestId: enable, values: { enabled: true } });
    await desktop.until((message) => message.requestId === enable && message.type === 'response');
    await desktop.until(
      (message) =>
        message.type === 'devices' &&
        message.devices.some((device) => device.id === deviceId && device.ready),
    );

    const insecure = { rejectUnauthorized: false };
    const { request } = await import('node:https');
    const cookie = await new Promise((resolve, reject) => {
      const login = request(
        `${url}/api/login`,
        {
          ...insecure,
          method: 'POST',
          headers: { Origin: url, 'Content-Type': 'application/json' },
        },
        (response) => {
          response.resume();
          resolve(String(response.headers['set-cookie']).split(';')[0]);
        },
      );
      login.on('error', reject);
      login.end(JSON.stringify({ password: token }));
    });
    const browser = await connect(`${url.replace('https:', 'wss:')}/api/ws`, {
      ...insecure,
      headers: { Origin: url, Cookie: cookie },
    });
    browser.send({ type: 'web.auth', protocolVersion: PROTOCOL_VERSION });
    await browser.until((message) => message.type === 'ready');
    const ask = async () => {
      const requestId = randomUUID();
      browser.send({ type: 'bg.log', requestId, deviceId, name, tail: 1 });
      const response = await browser.until(
        (message) => message.type === 'response' && message.requestId === requestId,
      );
      const log = response.ok
        ? await browser.until(
            (message) => message.type === 'bg.log' && message.requestId === requestId,
          )
        : undefined;
      return { ...response, log: log && JSON.parse(log.content) };
    };
    // A client without this answers as for any service it does not have, which the phone goes by.
    assert.equal((await ask()).code, 'bg_not_found');
    phone.attach(manager);
    assert.deepEqual((await ask()).log, { status: 'opened' });
  },
);
