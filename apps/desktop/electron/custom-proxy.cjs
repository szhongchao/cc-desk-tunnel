// [custom] The proxy the user sets for reaching the service: HTTP CONNECT or SOCKS5, with or without a sign-in.
// Every connection to the service takes it (connectService in proxy-bridge.mjs): control, execution channel, file
// panel, installer download and the service's upgrade, of the desktop client and of ccdt alike. While it is on nothing
// falls back to the system's proxy or to a direct connection: a proxy that fails, or settings that cannot be read,
// fail the connection. Only a service on this computer's loopback is reached without it.
//
// Kept in the desktop client's directory, which ccdt reads too, so the password is not encrypted with a key of the
// desktop program; like ccdt's tokens and the MCP servers' secrets, the file is for this account alone. The page is
// told only whether there is a password.
const { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { connect, isIP } = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const { failure, phrase } = require('./failure.cjs');

const proxyFile = (base) => path.join(base, 'custom-proxy.json');
const empty = {
  enabled: false,
  protocol: 'http',
  host: '',
  port: null,
  username: '',
  password: '',
};
const bytes = (text) => Buffer.byteLength(text, 'utf8');

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
// On Windows a file another process is replacing cannot be opened for a moment.
function patiently(action) {
  for (let tries = 1; ; tries++) {
    try {
      return action();
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code) || tries === 20) throw error;
      pause(20);
    }
  }
}
// The settings with their form checked; a failure says what is wrong. What is off may be incomplete.
function checked(value) {
  const text = (item) => (typeof item === 'string' ? item : '');
  const host = text(value?.host)
    .trim()
    .replace(/^\[(.*)\]$/, '$1');
  const proxy = {
    enabled: value?.enabled === true,
    protocol: value?.protocol === 'socks5' ? 'socks5' : 'http',
    host,
    port: value?.port === null || value?.port === '' ? null : Number(value?.port ?? NaN),
    username: text(value?.username),
    password: text(value?.password),
  };
  if ((proxy.enabled || host) && (!host || (!isIP(host) && !/^[A-Za-z0-9._-]{1,253}$/.test(host))))
    throw failure('custom:proxy.badHost');
  if (proxy.enabled || proxy.port !== null)
    if (!Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535)
      throw failure('custom:proxy.badPort');
  if (bytes(proxy.username) > 255 || bytes(proxy.password) > 255)
    throw failure('custom:proxy.badLogin');
  return proxy;
}
function readProxy(base) {
  let text;
  try {
    text = patiently(() => readFileSync(proxyFile(base), 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return { ...empty };
    throw failure('custom:proxy.unreadable', { file: proxyFile(base) });
  }
  try {
    return checked(JSON.parse(text));
  } catch {
    throw failure('custom:proxy.unreadable', { file: proxyFile(base) });
  }
}
// The settings the page sent: a password it leaves out is the one kept, which goes with its user name.
function merged(base, values) {
  let kept = '';
  if (values?.password === undefined)
    try {
      kept = readProxy(base).password;
    } catch {}
  const password = values?.username ? (values.password ?? kept) : '';
  return checked({ ...values, password });
}
function saveProxy(base, values) {
  const proxy = merged(base, values);
  mkdirSync(base, { recursive: true });
  const next = `${proxyFile(base)}.${randomBytes(6).toString('hex')}`;
  try {
    writeFileSync(next, `${JSON.stringify(proxy, null, 2)}\n`, { mode: 0o600 });
    patiently(() => renameSync(next, proxyFile(base)));
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
  return shown(proxy);
}
const shown = ({ password, ...proxy }) => ({ ...proxy, hasPassword: !!password });

const loopback = (host) => /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(host);
// `system` answers for an address as before; the user's proxy, while it is on, takes its place.
function throughCustomProxy(base, system) {
  return async (url) => {
    if (loopback(new URL(url).hostname)) return system(url);
    const proxy = readProxy(base);
    return proxy.enabled ? { ...proxy, custom: true } : system(url);
  };
}

function ipv6Bytes(host) {
  const [head, tail] = host.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail
    ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    : head;
  return Buffer.from(groups.map((group) => group.padStart(4, '0')).join(''), 'hex');
}
// A name goes to the proxy as it is, which looks it up: this computer may not be able to.
function socksAddress(target) {
  const host = target.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host) === 4) return Buffer.from([1, ...host.split('.').map(Number)]);
  if (isIP(host) === 6) return Buffer.concat([Buffer.from([4]), ipv6Bytes(host)]);
  return Buffer.concat([Buffer.from([3, bytes(host)]), Buffer.from(host)]);
}

// A TCP connection to the target through the proxy. A failure has its words in `phrase`; its `message` and `code` are
// what connect-errors.mjs tells the passing ones by.
async function openCustomProxy(proxy, host, port, timeoutMs = 15000) {
  const values = { proxy: `${proxy.host}:${proxy.port}`, target: `${host}:${port}` };
  const failed = (name, message, more = {}) =>
    Object.assign(new Error(message), {
      phrase: phrase(`custom:proxy.${name}`, { ...values, ...more }),
    });
  const refused = (reason) =>
    failed('refused', `Proxy refused the connection: ${reason}`, { reason });
  const badLogin = () => failed('loginRefused', 'Proxy refused the sign-in');

  const socket = connect({ host: proxy.host, port: proxy.port });
  let held = Buffer.alloc(0);
  let ended;
  let wake = () => {};
  const end = (error) => {
    ended ??= error;
    wake();
  };
  const onData = (chunk) => {
    held = Buffer.concat([held, chunk]);
    wake();
  };
  const onError = (error) =>
    end(
      Object.assign(failed('unreachable', error.message, { reason: error.code ?? error.message }), {
        code: error.code,
      }),
    );
  const onClose = () => end(refused('connection closed'));
  const timer = setTimeout(() => end(failed('timeout', 'Proxy timed out')), timeoutMs);
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);
  // The next answer, whose length `measure` tells once enough of it is there. What a proxy said before it hung up counts.
  async function answer(measure) {
    for (;;) {
      const length = measure(held);
      if (length && held.length >= length) {
        const part = held.subarray(0, length);
        held = held.subarray(length);
        return part;
      }
      if (ended) throw ended;
      if (held.length > 16384) throw refused('answer too long');
      await new Promise((resolve) => (wake = resolve));
    }
  }
  async function http() {
    const login = proxy.username
      ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n`
      : '';
    socket.write(`CONNECT ${values.target} HTTP/1.1\r\nHost: ${values.target}\r\n${login}\r\n`);
    const head = await answer((data) => {
      const at = data.indexOf('\r\n\r\n');
      return at < 0 ? 0 : at + 4;
    });
    const line = head.toString('latin1').split('\r\n')[0].slice(0, 200);
    if (/^HTTP\/1\.[01] 407/.test(line)) throw badLogin();
    if (!/^HTTP\/1\.[01] 2\d\d/.test(line)) throw refused(line);
  }
  async function socks5() {
    socket.write(Buffer.from(proxy.username ? [5, 2, 0, 2] : [5, 1, 0]));
    const [version, method] = await answer(() => 2);
    if (version !== 5) throw refused('not SOCKS5');
    if (method === 2 && proxy.username) {
      const field = (text) => Buffer.concat([Buffer.from([bytes(text)]), Buffer.from(text)]);
      socket.write(Buffer.concat([Buffer.from([1]), field(proxy.username), field(proxy.password)]));
      if ((await answer(() => 2))[1] !== 0) throw badLogin();
    } else if (method !== 0) throw badLogin();
    const wanted = Buffer.alloc(2);
    wanted.writeUInt16BE(port);
    socket.write(Buffer.concat([Buffer.from([5, 1, 0]), socksAddress(host), wanted]));
    // Refusals may come without the address, so the code is read first.
    const head = await answer(() => 2);
    if (head[1] !== 0) throw refused(`SOCKS5 ${head[1]}`);
    await answer((data) =>
      data.length < 3 ? 0 : data[1] === 1 ? 8 : data[1] === 4 ? 20 : 5 + data[2],
    );
  }
  try {
    await (proxy.protocol === 'socks5' ? socks5() : http());
    if (ended) throw ended;
    // The target stays silent until this side starts TLS.
    if (held.length) throw refused('unexpected data');
    socket.pause();
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(timer);
    socket.off('data', onData);
    socket.off('close', onClose);
    // A socket given up may still report an error, which nobody waits for.
    if (!socket.destroyed) socket.off('error', onError);
  }
}

// Whether the service at `url` answers through the proxy; resolves to the milliseconds it took. The TLS handshake is
// made because some proxies accept a connection before they have reached its target. Nothing is sent to the service,
// so its certificate is not judged here.
async function testProxy(proxy, url, timeoutMs = 15000) {
  let address;
  try {
    address = new URL(url);
  } catch {}
  if (address?.protocol !== 'wss:') throw failure('custom:proxy.noService');
  if (loopback(address.hostname)) throw failure('custom:proxy.localService');
  const port = Number(address.port || 443);
  const began = Date.now();
  const socket = await openCustomProxy(proxy, address.hostname, port, timeoutMs);
  const host = address.hostname.replace(/^\[(.*)\]$/, '$1');
  const secure = tls.connect({
    socket,
    servername: isIP(host) ? undefined : host,
    rejectUnauthorized: false,
  });
  const timer = setTimeout(() => secure.destroy(new Error('timed out')), timeoutMs);
  try {
    await once(secure, 'secureConnect');
    return Date.now() - began;
  } catch (error) {
    throw failure('custom:proxy.noAnswer', {
      target: `${address.hostname}:${port}`,
      reason: error.code ?? error.message,
    });
  } finally {
    clearTimeout(timer);
    secure.on('error', () => {});
    secure.destroy();
  }
}

// The settings page's requests. `reconnect` ends the window's connection as a fault on the way would, for the page to
// make it again: unlike signing out, the service keeps its runs.
function registerCustomProxy({ handle, base, reconnect }) {
  handle('custom-proxy:load', () => {
    try {
      return shown(readProxy(base));
    } catch (error) {
      return { ...shown(empty), problem: error.phrase };
    }
  });
  handle('custom-proxy:save', (_event, values) => saveProxy(base, values));
  handle('custom-proxy:test', (_event, values, url) =>
    testProxy(merged(base, { ...values, enabled: true }), String(url)),
  );
  handle('custom-proxy:reconnect', () => reconnect());
}

module.exports = {
  openCustomProxy,
  proxyFile,
  readProxy,
  registerCustomProxy,
  saveProxy,
  testProxy,
  throughCustomProxy,
};
