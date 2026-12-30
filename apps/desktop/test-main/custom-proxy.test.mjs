// [custom] The user's proxy to the service (electron/custom-proxy.cjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createTlsServer } from 'node:tls';
import { promisify } from 'node:util';
import { WebSocket, WebSocketServer } from 'ws';
import {
  openCustomProxy,
  proxyFile,
  readProxy,
  registerCustomProxy,
  saveProxy,
  testProxy,
  throughCustomProxy,
} from '../electron/custom-proxy.cjs';
import { controlFailure, passing } from '../electron/connect-errors.mjs';
import { connectService, openProxyBridge } from '../electron/proxy-bridge.mjs';
import { say } from '../electron/words.mjs';

const login = { username: '用户', password: 'p:ss' };
async function listen(t, handler) {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    handler(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return server.address().port;
}
function relay(client, port, greeting) {
  const target = connect(port, '127.0.0.1', () => {
    client.write(greeting);
    client.pipe(target).pipe(client);
  });
  target.on('error', () => client.destroy());
}
// Every target is taken to be `port` of this computer; `asked` hears the address that was named.
const httpProxy = (t, port, asked, { auth = false } = {}) =>
  listen(t, (client) =>
    client.once('data', (data) => {
      const head = data.toString('latin1');
      asked.push(/^CONNECT (\S+)/.exec(head)[1]);
      const given = /Proxy-Authorization: Basic (\S+)/.exec(head)?.[1];
      const wanted = Buffer.from(`${login.username}:${login.password}`).toString('base64');
      if (auth && given !== wanted)
        return client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      relay(client, port, 'HTTP/1.1 200 OK\r\n\r\n');
    }),
  );
const socksProxy = (t, port, asked, { auth = false, reply = 0 } = {}) =>
  listen(t, async (client) => {
    const next = async () => (await once(client, 'data'))[0];
    const hello = await next();
    const method = auth ? 2 : 0;
    if (!hello.subarray(2).includes(method)) return client.end(Buffer.from([5, 255]));
    client.write(Buffer.from([5, method]));
    if (auth) {
      const sent = await next();
      const name = sent.subarray(2, 2 + sent[1]).toString();
      const word = sent.subarray(3 + sent[1]).toString();
      const good = name === login.username && word === login.password;
      client.write(Buffer.from([1, good ? 0 : 1]));
      if (!good) return client.end();
    }
    const request = await next();
    const size = { 1: 4, 3: request[4] + 1, 4: 16 }[request[3]];
    asked.push([
      request[3],
      request.subarray(4, 4 + size).toString('hex'),
      request.readUInt16BE(4 + size),
    ]);
    if (reply) return client.end(Buffer.from([5, reply, 0, 1, 0, 0, 0, 0, 0, 0]));
    // In two parts, as a slow network may deliver it.
    client.write(Buffer.from([5, 0, 0]));
    setTimeout(() => relay(client, port, Buffer.from([1, 0, 0, 0, 0, 0, 0])), 20);
  });
async function echoes(socket) {
  socket.resume();
  socket.write('ping');
  assert.equal(String((await once(socket, 'data'))[0]), 'ping');
  socket.destroy();
}
const at = (protocol, port, more = {}) => ({
  enabled: true,
  custom: true,
  protocol,
  host: '127.0.0.1',
  port,
  username: '',
  password: '',
  ...more,
});
function folder(t) {
  const base = mkdtempSync(join(tmpdir(), 'ccdt-custom-proxy-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

test('HTTP and SOCKS5 proxies carry a connection, with and without a sign-in', async (t) => {
  const echo = await listen(t, (socket) => socket.pipe(socket));
  for (const auth of [false, true]) {
    const more = auth ? login : {};
    const asked = [];
    await echoes(
      await openCustomProxy(
        at('http', await httpProxy(t, echo, asked, { auth }), more),
        'vps.example',
        443,
      ),
    );
    assert.deepEqual(asked, ['vps.example:443']);
    const named = [];
    const socks = at('socks5', await socksProxy(t, echo, named, { auth }), more);
    // A name is left for the proxy to look up; addresses go in their own forms.
    for (const host of ['vps.example', '10.1.2.3', '[2001:db8::1]'])
      await echoes(await openCustomProxy(socks, host, 8443));
    assert.deepEqual(named, [
      [3, `0b${Buffer.from('vps.example').toString('hex')}`, 8443],
      [1, '0a010203', 8443],
      [4, '20010db8000000000000000000000001', 8443],
    ]);
  }
});

test('a proxy that fails says which one and why, in words of its own', async (t) => {
  const refusal = async (proxy, timeout) => {
    const error = await openCustomProxy(proxy, 'vps.example', 443, timeout).then(
      () => assert.fail('connected'),
      (failure) => failure,
    );
    // A fault of the proxy is one a connected window tries again after.
    assert.equal(passing(error), true, error.message);
    return say(controlFailure(error, 'vps.example:443', proxy));
  };
  const wrong = { username: 'a', password: 'b' };
  assert.match(
    await refusal(at('http', await httpProxy(t, 1, [], { auth: true }), wrong)),
    /拒绝了登录/,
  );
  assert.match(
    await refusal(at('socks5', await socksProxy(t, 1, [], { auth: true }), wrong)),
    /拒绝了登录/,
  );
  assert.match(
    await refusal(at('socks5', await socksProxy(t, 1, [], { auth: true }))),
    /拒绝了登录/,
  );
  assert.match(await refusal(at('socks5', await socksProxy(t, 1, [], { reply: 5 }))), /SOCKS5 5/);
  assert.match(
    await refusal(at('http', await listen(t, (s) => s.end('HTTP/1.1 403 No\r\n\r\n')))),
    /403 No/,
  );
  assert.match(await refusal(at('http', await listen(t, () => {})), 200), /超时/);
  const gone = createServer();
  gone.listen(0, '127.0.0.1');
  await once(gone, 'listening');
  const { port } = gone.address();
  await new Promise((done) => gone.close(done));
  assert.match(
    await refusal(at('http', port)),
    new RegExp(`连不上代理 127.0.0.1:${port}（ECONNREFUSED）`),
  );
});

test('while on the proxy takes the place of the system one; settings that cannot be read stop the connection', async (t) => {
  const base = folder(t);
  const resolve = throughCustomProxy(base, async () => 'DIRECT');
  const url = 'https://vps.example:443';
  assert.equal(await resolve(url), 'DIRECT');
  saveProxy(base, { enabled: true, protocol: 'socks5', host: ' proxy.lan ', port: 1080, ...login });
  assert.deepEqual(await resolve(url), at('socks5', 1080, { host: 'proxy.lan', ...login }));
  for (const local of ['https://127.0.0.1:8787', 'https://localhost:1', 'https://[::1]:1'])
    assert.equal(await resolve(local), 'DIRECT');
  saveProxy(base, { ...readProxy(base), enabled: false });
  assert.equal(await resolve(url), 'DIRECT');
  writeFileSync(proxyFile(base), '{ "enabled": tr');
  const error = await connectService(new URL('wss://vps.example/ws'), {}, resolve).then(
    () => assert.fail('connected'),
    (failure) => failure,
  );
  assert.match(say(controlFailure(error, 'vps.example:443', null)), /无法读取代理设置/);
});

test('the page never gets the password, and keeps it by leaving it out', async (t) => {
  const base = folder(t);
  const handlers = {};
  registerCustomProxy({ handle: (name, run) => (handlers[name] = run), base, reconnect() {} });
  const save = (values) => handlers['custom-proxy:save'](null, values);
  const kept = { enabled: true, protocol: 'http', host: '10.0.0.1', port: 7890, username: 'me' };
  assert.deepEqual(save({ ...kept, password: 'secret' }), { ...kept, hasPassword: true });
  assert.deepEqual(handlers['custom-proxy:load'](), { ...kept, hasPassword: true });
  save({ ...kept, port: 7891 });
  assert.equal(readProxy(base).password, 'secret');
  assert.equal(save({ ...kept, username: '' }).hasPassword, false);
  assert.doesNotMatch(readFileSync(proxyFile(base), 'utf8'), /secret/);
  for (const bad of [
    { host: '' },
    { host: 'http://a' },
    { port: null },
    { port: 70000 },
    { port: 1.5 },
  ])
    assert.throws(() => save({ ...kept, ...bad }), /custom:proxy\.bad/);
  writeFileSync(proxyFile(base), 'x');
  assert.equal(handlers['custom-proxy:load']().problem.key, 'custom:proxy.unreadable');
});

// A throwaway certificate made in memory by PowerShell, as in system-proxy.test.mjs.
async function selfSigned() {
  const script = `$key = [Security.Cryptography.RSA]::Create(2048)
    $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=vps.example', $key, 'SHA256', [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $certificate = $request.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddDays(1))
    @{ cert = $certificate.ExportCertificatePem(); key = $key.ExportPkcs8PrivateKeyPem() } | ConvertTo-Json -Compress`;
  const { stdout } = await promisify(execFile)(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { windowsHide: true },
  );
  return JSON.parse(stdout);
}
test(
  'TLS to the service runs through the proxy, and the test of the settings tells a target not reached',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const { cert, key } = await selfSigned();
    const service = createTlsServer({ cert, key }, (socket) => socket.on('error', () => {}));
    service.on('tlsClientError', () => {});
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    t.after(() => service.close());
    const asked = [];
    const url = 'wss://vps.example/ws';
    for (const make of [httpProxy, socksProxy]) {
      const proxy = at(
        make === httpProxy ? 'http' : 'socks5',
        await make(t, service.address().port, asked),
      );
      const { fingerprint256: fingerprint } = new X509Certificate(cert);
      const secure = await connectService(new URL(url), { fingerprint }, async () => proxy);
      assert.equal(secure.getPeerCertificate().fingerprint256, fingerprint);
      secure.destroy();
      assert.equal(typeof (await testProxy(proxy, url)), 'number');
    }
    assert.equal(asked.length, 4);
    // Some proxies accept before they have reached the target.
    const eager = at(
      'http',
      await listen(t, (s) => s.once('data', () => s.end('HTTP/1.1 200 OK\r\n\r\n'))),
    );
    await assert.rejects(testProxy(eager, url), /custom:proxy\./);
    await assert.rejects(testProxy(eager, 'ws://127.0.0.1:1/ws'), /noService/);
    await assert.rejects(testProxy(eager, 'wss://127.0.0.1:1/ws'), /localService/);
  },
);
test(
  'reconnecting ends the connection as a fault would: the service is not told that the user left',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const { cert, key } = await selfSigned();
    const service = createHttpsServer({ cert, key });
    const messages = [];
    const ended = Promise.withResolvers();
    new WebSocketServer({ server: service }).on('connection', (socket) => {
      socket.on('message', (raw) => messages.push(JSON.parse(String(raw)).type));
      socket.on('close', ended.resolve);
    });
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    t.after(() => service.close());
    const proxy = at('socks5', await socksProxy(t, service.address().port, []));
    const { fingerprint256: fingerprint } = new X509Certificate(cert);
    const bridge = await openProxyBridge(
      { url: 'wss://vps.example/ws', fingerprint },
      { resolveProxy: async () => proxy },
      () => {},
      [undefined],
    );
    const local = new WebSocket(bridge.url);
    await once(local, 'open');
    local.send(JSON.stringify({ type: 'auth', token: 'secret' }));
    while (!messages.length) await new Promise((resolve) => setTimeout(resolve, 20));
    const closed = once(local, 'close');
    await bridge.close(true);
    await Promise.all([closed, ended.promise]);
    assert.deepEqual(messages, ['auth']);
  },
);
