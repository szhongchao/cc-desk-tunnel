// [custom] Opens a session's ccdt terminal on the computer the session is on, asked for from another one. The two
// desktop clients pass small files through a folder in that computer's home directory, which the file panel's SFTP
// reaches already, so the service needs to know nothing of it:
//   <id>.request.json  written by the asking client; holds the session's ID and no credential
//   <id>.taken         made by the client there that takes the request, which it then removes; only one can make it
//   <id>.answer.json   how it went, for the asking client, which removes it
// A client there opens the terminal only for a session it knows itself, signed in with its own token.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const { homedir, tmpdir } = require('node:os');
const path = require('node:path');
const { failure } = require('./failure.cjs');
const { createPhoneCcdt } = require('./custom-phone-ccdt.cjs');

const FOLDER = ['.cc-desk-tunnel-custom', 'remote-ccdt'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const requestName = /^([0-9a-f-]{36})\.request\.json$/i;
const WAITS = {
  // How often the folder is looked at, by the client there and by the one asking.
  watch: 1000,
  poll: 500,
  // How long a client there has to take the request, and then to answer: ccdt is run twice before the terminal, each
  // run given a minute (see ccdt.mjs).
  take: 10_000,
  answer: 150_000,
  // A request its sender could not withdraw is not opened long after; what is left over is removed.
  stale: 30_000,
  leftover: 10 * 60_000,
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The asking side. `files` are the file panel's operations (files.mjs), `device` the ID of the computer.
async function askRemote(files, device, sessionId, waits = WAITS) {
  if (!uuid.test(device) || !uuid.test(sessionId)) throw new Error('Expected IDs');
  const id = randomUUID();
  let folder = await files.home(device);
  for (const name of FOLDER) {
    folder = path.posix.join(folder, name);
    // There already, mostly. If it could not be made, writing into it says why.
    await files.mkdir(device, folder).catch(() => {});
  }
  const at = (name) => path.posix.join(folder, name);
  const request = at(`${id}.request.json`);
  const temporary = await fs.mkdtemp(path.join(tmpdir(), 'ccdt-remote-'));
  try {
    // Named as a request only once it is whole.
    const part = `${id}.part`;
    await fs.writeFile(path.join(temporary, part), JSON.stringify({ version: 1, sessionId }));
    await files.transfer({
      from: { target: 'local', paths: [path.join(temporary, part)] },
      to: { target: device, dir: folder },
      conflict: 'exclusive',
    });
    await files.rename(device, at(part), request);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
  const withdraw = () =>
    files.remove(device, [request]).then(
      () => true,
      () => false,
    );
  const began = Date.now();
  let taken = false;
  try {
    for (;;) {
      const names = (await files.list(device, folder)).map((entry) => entry.name);
      if (names.includes(`${id}.answer.json`)) {
        const { bytes } = await files.read(device, at(`${id}.answer.json`));
        await files.remove(device, [at(`${id}.answer.json`)]).catch(() => {});
        return answerOf(JSON.parse(Buffer.from(bytes).toString('utf8')));
      }
      taken ||= !names.includes(`${id}.request.json`);
      const waited = Date.now() - began;
      // Withdrawn, it cannot open later by surprise; if it is gone, it was taken this moment.
      if (!taken && waited > waits.take) {
        if (await withdraw()) throw failure('custom:remoteCcdt.noAnswer');
        taken = true;
      }
      if (waited > waits.answer) throw failure('custom:remoteCcdt.noResult');
      await sleep(waits.poll);
    }
  } catch (error) {
    if (!taken) await withdraw();
    throw error;
  }
}

// What the other computer wrote, held to what the page expects.
function answerOf(value) {
  const words = (item) => (typeof item === 'string' ? item.slice(0, 1000) : '');
  switch (value?.status) {
    case 'opened':
    case 'missing':
      return { status: value.status };
    case 'outdated':
      return { status: 'outdated', installed: words(value.installed) };
    default:
      return { status: 'failed', error: words(value?.error) };
  }
}

// The side asked. `heard` is told of each request waiting, again at each look until one takes it.
function watchRequests(heard, { home = homedir(), waits = WAITS } = {}) {
  const folder = path.join(home, ...FOLDER);
  const file = (id, kind) => {
    if (!uuid.test(id)) throw new Error('Expected an ID');
    return path.join(folder, `${id}.${kind}`);
  };
  async function look() {
    let names;
    try {
      names = await fs.readdir(folder);
    } catch {
      // Nobody has asked this computer yet.
      return;
    }
    for (const name of names)
      try {
        const full = path.join(folder, name);
        // By this computer's clock throughout: it wrote the file, whoever sent it.
        const age = Date.now() - (await fs.stat(full)).mtimeMs;
        const id = requestName.exec(name)?.[1];
        if (age > (id ? waits.stale : waits.leftover)) await fs.rm(full, { force: true });
        else if (id) {
          const { version, sessionId } = JSON.parse(await fs.readFile(full, 'utf8'));
          if (version === 1 && uuid.test(sessionId)) heard({ id, sessionId });
        }
      } catch {
        // Taken or withdrawn while it was looked at.
      }
  }
  let timer;
  let closed = false;
  const next = () => {
    if (closed) return;
    timer = setTimeout(() => void look().finally(next), waits.watch);
    timer.unref();
  };
  next();
  return {
    // Whether the request is this client's to answer. Not by renaming the request: on Windows two renames of one file
    // at the same moment may both succeed.
    async take(id) {
      const taken = file(id, 'taken');
      try {
        await fs.writeFile(taken, '', { flag: 'wx' });
      } catch {
        return false;
      }
      try {
        await fs.rm(file(id, 'request.json'));
        return true;
      } catch {
        // Withdrawn, or answered already.
        await fs.rm(taken, { force: true });
        return false;
      }
    },
    async answer(id, result) {
      const part = file(id, 'answer.part');
      await fs.writeFile(part, JSON.stringify(answerOf(result)));
      await fs.rename(part, file(id, 'answer.json'));
      await fs.rm(file(id, 'taken'), { force: true });
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}

// `panel` gives the file panel's operations over the window's connection; `send` tells the main window. Returns what
// answers a phone (custom-phone-ccdt.cjs), whose requests the window takes and answers as another computer's.
function registerRemoteCcdt({ handle, panel, send }) {
  const ask = (request) => send('custom-remote-ccdt:request', request);
  const watcher = watchRequests(ask);
  const phone = createPhoneCcdt(ask);
  handle('custom-remote-ccdt:open', async (_event, device, sessionId) =>
    askRemote(await panel(), String(device), String(sessionId)),
  );
  handle(
    'custom-remote-ccdt:take',
    (_event, id) => phone.take(String(id)) ?? watcher.take(String(id)),
  );
  handle('custom-remote-ccdt:answer', async (_event, id, result) => {
    if (!phone.answer(String(id), answerOf(result))) await watcher.answer(String(id), result);
  });
  return phone;
}

module.exports = { FOLDER, askRemote, registerRemoteCcdt, watchRequests };
