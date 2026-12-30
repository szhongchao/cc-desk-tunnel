// [custom] Opening ccdt on the computer a session is on, asked for from another (electron/custom-remote-ccdt.cjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FOLDER, askRemote, watchRequests } from '../electron/custom-remote-ccdt.cjs';

const waits = { watch: 20, poll: 20, take: 400, answer: 3000, stale: 2000, leftover: 60_000 };
const device = randomUUID();
const session = randomUUID();

// The other computer's home directory, with the file panel's operations on it.
async function computer(t) {
  const home = await fs.mkdtemp(path.join(tmpdir(), 'remote-ccdt-test-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const files = {
    home: async () => home.replaceAll('\\', '/'),
    mkdir: (_device, folder) => fs.mkdir(folder),
    list: async (_device, folder) => (await fs.readdir(folder)).map((name) => ({ name })),
    read: async (_device, file) => ({ bytes: await fs.readFile(file) }),
    rename: (_device, from, to) => fs.rename(from, to),
    remove: async (_device, items) => {
      for (const item of items) await fs.rm(item);
    },
    transfer: async ({ from, to }) => {
      for (const file of from.paths)
        await fs.copyFile(file, path.join(to.dir, path.basename(file)));
    },
  };
  const folder = path.join(home, ...FOLDER);
  return { home, files, folder, left: () => fs.readdir(folder) };
}

test('a request is taken by one client there, and its answer comes back', async (t) => {
  const { home, files, left } = await computer(t);
  const taken = [];
  const clients = ['a', 'b'].map((name) => {
    const watcher = watchRequests(
      async ({ id, sessionId }) => {
        assert.equal(sessionId, session);
        if (!(await watcher.take(id))) return;
        taken.push(name);
        await watcher.answer(id, { status: 'opened', extra: 'dropped' });
      },
      { home, waits },
    );
    t.after(() => watcher.close());
    return watcher;
  });
  assert.equal(clients.length, 2);
  assert.deepEqual(await askRemote(files, device, session, waits), { status: 'opened' });
  assert.equal(taken.length, 1);
  await assert.doesNotReject(async () => {
    for (let i = 0; i < 50 && (await left()).length; i++)
      await new Promise((r) => setTimeout(r, 20));
  });
  assert.deepEqual(await left(), []);
});

test('of many clients taking a request at once, one gets it', async (t) => {
  const { home, folder } = await computer(t);
  await fs.mkdir(folder, { recursive: true });
  const watchers = Array.from({ length: 6 }, () => watchRequests(() => {}, { home, waits }));
  t.after(() => watchers.forEach((watcher) => watcher.close()));
  for (let round = 0; round < 100; round++) {
    const id = randomUUID();
    await fs.writeFile(
      path.join(folder, `${id}.request.json`),
      JSON.stringify({ version: 1, sessionId: session }),
    );
    const got = await Promise.all(watchers.map((watcher) => watcher.take(id)));
    assert.equal(got.filter(Boolean).length, 1);
  }
});

test('why it failed there is told here', async (t) => {
  const { home, files } = await computer(t);
  const watcher = watchRequests(
    async ({ id }) => {
      if (await watcher.take(id)) await watcher.answer(id, { status: 'failed', error: '没有终端' });
    },
    { home, waits },
  );
  t.after(() => watcher.close());
  assert.deepEqual(await askRemote(files, device, session, waits), {
    status: 'failed',
    error: '没有终端',
  });
});

test('a request nobody takes is withdrawn', async (t) => {
  const { files, left } = await computer(t);
  await assert.rejects(askRemote(files, device, session, waits), (error) => {
    assert.equal(error.phrase.key, 'custom:remoteCcdt.noAnswer');
    return true;
  });
  assert.deepEqual(await left(), []);
});

test('a request taken but never answered ends too', async (t) => {
  const { home, files } = await computer(t);
  const watcher = watchRequests(({ id }) => void watcher.take(id), { home, waits });
  t.after(() => watcher.close());
  await assert.rejects(
    askRemote(files, device, session, { ...waits, answer: 800 }),
    (error) => error.phrase.key === 'custom:remoteCcdt.noResult',
  );
});

test('an old request is removed unheard, and one that is not a request is passed over', async (t) => {
  const { home, folder, left } = await computer(t);
  await fs.mkdir(folder, { recursive: true });
  const old = path.join(folder, `${randomUUID()}.request.json`);
  await fs.writeFile(old, JSON.stringify({ version: 1, sessionId: session }));
  const before = new Date(Date.now() - 60_000);
  await fs.utimes(old, before, before);
  const bad = `${randomUUID()}.request.json`;
  await fs.writeFile(path.join(folder, bad), JSON.stringify({ version: 1, sessionId: '"&calc' }));
  const heard = [];
  const watcher = watchRequests((request) => heard.push(request), { home, waits });
  t.after(() => watcher.close());
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(heard, []);
  assert.deepEqual(await left(), [bad]);
  await assert.rejects(watcher.take('../../x'));
});
