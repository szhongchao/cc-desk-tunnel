// [custom] Opening ccdt here or on the computer the session is on, from the "SDK" chip and the session menu
// (CustomRemoteCcdt.tsx), and answering another computer that asks.
import { test, expect } from '@playwright/test';
import type { Page, WebSocketRoute } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { PROTOCOL_VERSION } from '@cc-desk-tunnel/protocol';
import { screenshots } from './helpers.ts';

const folder = resolve(screenshots, '远程ccdt');
mkdirSync(folder, { recursive: true });

type Calls = {
  calls: unknown[][];
  result: unknown;
  ask?: (request: { id: string; sessionId: string }) => void;
};
const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { remoteTest: Calls }).remoteTest.calls);

test('the SDK chip opens ccdt here or on the session’s computer, and a request from another is answered', async ({
  page,
}) => {
  const now = new Date().toISOString();
  const here = { id: randomUUID(), name: '公司Mac' };
  const there = { id: randomUUID(), name: '上海主机' };
  const session = (title: string, device: typeof here) => ({
    id: randomUUID(),
    title,
    autoTitle: false,
    projectPath: 'D:\\工作\\远程',
    device,
    permissionMode: 'default',
    model: null,
    effort: null,
    createdAt: now,
    updatedAt: now,
    activeRun: null,
  });
  const remote = session('上海的会话', there);
  const local = session('本机的会话', here);
  await page.addInitScript((id) => localStorage.setItem('proxy-device', id), here.id);
  let socket: WebSocketRoute;
  let signedIn = 0;
  const online = (ready: boolean) =>
    socket.send(
      JSON.stringify({
        type: 'devices',
        devices: [
          { ...here, ready: true },
          { ...there, ready },
        ],
      }),
    );
  await page.routeWebSocket('ws://127.0.0.1:18898/ws', (route) => {
    socket = route;
    const send = (value: unknown) => route.send(JSON.stringify(value));
    route.onMessage(async (raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === 'device') return;
      if (message.type === 'auth') {
        // Signed in again, the page finds the desktop client's side from the start (see the end of the test).
        if (signedIn)
          await page.evaluate(() => {
            const kept = (window as unknown as { keptDesktop: unknown }).keptDesktop;
            Object.defineProperty(window, 'desktop', { configurable: true, value: kept });
          });
        send({
          type: 'ready',
          protocolVersion: PROTOCOL_VERSION,
          serverDeviceId: '00000000-0000-4000-8000-000000000001',
          version: '0.0.1',
          connectionId: randomUUID(),
          adapter: 'claude-code',
          projects: [],
          sessions: [remote, local],
        });
        online(true);
        signedIn++;
        return;
      }
      if (message.type === 'session.subscribe')
        send({
          type: 'session.snapshot',
          requestId: message.requestId,
          session: message.sessionId === remote.id ? remote : local,
          mode: 'replace',
          firstSequence: 0,
          lastSequence: 0,
          hasEarlier: false,
          events: [],
        });
      send({ type: 'response', requestId: message.requestId, ok: true });
    });
  });
  await page.goto('/');
  await page.getByLabel('服务地址', { exact: true }).fill('ws://127.0.0.1:18898/ws');
  await page
    .getByLabel('服务凭据', { exact: true })
    .fill('test-only-terminal-token-with-enough-length');
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.getByRole('button', { name: '展开其他设备的会话' }).click();
  const row = page.locator('.session-row').filter({ hasText: '上海的会话' });
  const group = page.getByRole('button', { name: /上海主机/ }).first();
  await expect(row.or(group).first()).toBeVisible();
  if (!(await row.isVisible())) await group.click();
  await row.locator('.session-select').click();
  const chip = page.locator('.composer-context .surface-chip');
  await expect(chip).toHaveText('SDK');

  // The desktop client's side, put in place once the page is up; everything else of it answers nothing.
  await page.evaluate(() => {
    const state: Calls = { calls: [], result: { status: 'opened' } };
    (window as unknown as { remoteTest: Calls }).remoteTest = state;
    const known: Record<string, unknown> = {
      platform: 'darwin',
      boot: {},
      // Parts of it the page asks for by name, absent here.
      ...Object.fromEntries(
        ['browser', 'mcp', 'bg', 'files', 'forwards', 'customProxy', 'dev'].map((part) => [
          part,
          undefined,
        ]),
      ),
      openInCcdt: async (request: { sessionId: string; projectPath?: string }) => {
        state.calls.push(['here', request.sessionId, request.projectPath ?? null]);
        return { status: 'opened' };
      },
      remoteCcdt: {
        open: async (device: string, id: string) => {
          state.calls.push(['open', device, id]);
          return state.result;
        },
        take: async (id: string) => {
          state.calls.push(['take', id]);
          return true;
        },
        answer: async (id: string, result: unknown) => {
          state.calls.push(['answer', id, result]);
        },
        onRequest: (callback: Calls['ask']) => {
          state.ask = callback;
          return () => {};
        },
      },
    };
    Object.defineProperty(window, 'desktop', {
      configurable: true,
      value: new Proxy(known, {
        get: (target, key) =>
          key in target
            ? target[String(key)]
            : String(key).startsWith('on')
              ? () => () => {}
              : async () => null,
      }),
    });
  });

  // The page is drawn again with it.
  online(true);

  const item = (name: string) => page.getByRole('menuitem', { name });
  await chip.click();
  await expect(page.getByRole('menuitem')).toHaveCount(2);
  await expect(item('用 ccdt 打开')).toBeEnabled();
  await expect(item('远程 ccdt 打开')).toContainText('在“上海主机”上打开终端');
  await page.screenshot({ path: resolve(folder, '01-SDK菜单.png') });
  await item('远程 ccdt 打开').click();
  await expect.poll(() => calls(page)).toEqual([['open', there.id, remote.id]]);
  await expect(page.getByRole('menu')).toHaveCount(0);

  // Why it did not open there is said here.
  await page.evaluate(() => {
    (window as unknown as { remoteTest: Calls }).remoteTest.result = {
      status: 'failed',
      error: '没有终端程序',
    };
  });
  await chip.click();
  await item('远程 ccdt 打开').click();
  await expect(page.getByText('没能在“上海主机”上打开 ccdt：没有终端程序')).toBeVisible();

  await chip.click();
  await item('用 ccdt 打开').click();
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual(['here', remote.id, null]);

  // With a terminal open on it, the CLI chip has it too, beside going on in the app.
  const run = {
    id: randomUUID(),
    status: 'running',
    connectionId: randomUUID(),
    surface: 'terminal',
    activity: 'working',
    holder: here.name,
  };
  const updated = (activeRun: typeof run | null) =>
    socket.send(JSON.stringify({ type: 'session.updated', session: { ...remote, activeRun } }));
  updated(run);
  await expect(chip).toHaveText('CLI');
  await chip.click();
  await expect(page.getByRole('menuitem')).toHaveCount(2);
  await expect(item('接着聊')).toBeEnabled();
  await page.screenshot({ path: resolve(folder, '03-CLI菜单.png') });
  await item('远程 ccdt 打开').click();
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual(['open', there.id, remote.id]);
  updated(null);
  await expect(chip).toHaveText('SDK');

  // The session menu has it for another computer's session, while that computer is connected.
  await row.click({ button: 'right' });
  await expect(item('远程 ccdt 打开')).toBeEnabled();
  await page.screenshot({ path: resolve(folder, '02-会话菜单.png') });
  await page.keyboard.press('Escape');
  online(false);
  await row.click({ button: 'right' });
  await expect(item('远程 ccdt 打开')).toBeDisabled();
  await page.keyboard.press('Escape');
  online(true);

  // A session of this computer has nowhere else to open: its menus show the item, not to be chosen.
  await page.locator('.session-row').filter({ hasText: '本机的会话' }).click({ button: 'right' });
  await expect(item('远程 ccdt 打开')).toBeDisabled();
  await expect(item('远程 ccdt 打开')).toContainText('会话就在这台电脑上');
  await expect(item('用 ccdt 打开')).toBeEnabled();
  await page.screenshot({ path: resolve(folder, '04-本机会话菜单.png') });
  await page.keyboard.press('Escape');
  await page.getByText('本机的会话').first().click();
  await chip.click();
  await expect(item('远程 ccdt 打开')).toBeDisabled();
  await expect(item('远程 ccdt 打开')).toContainText('会话就在这台电脑上');
  await expect(item('用 ccdt 打开')).toBeEnabled();
  await page.keyboard.press('Escape');

  // Asked by another computer, this one opens its own session in its folder; another's it leaves alone.
  await page.evaluate(() => {
    Object.assign(window, { keptDesktop: window.desktop });
    Object.defineProperty(window, 'desktop', { configurable: true, value: undefined });
  });
  await socket!.close();
  await page
    .getByLabel('服务凭据', { exact: true })
    .fill('test-only-terminal-token-with-enough-length');
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await expect.poll(() => signedIn).toBe(2);
  await expect
    .poll(() => page.evaluate(() => !!(window as unknown as { remoteTest: Calls }).remoteTest.ask))
    .toBe(true);
  const before = (await calls(page)).length;
  await page.evaluate(
    ([mine, others]) => {
      const { ask } = (window as unknown as { remoteTest: Calls }).remoteTest;
      ask!({ id: 'other', sessionId: others! });
      ask!({ id: 'mine', sessionId: mine! });
    },
    [local.id, remote.id],
  );
  await expect
    .poll(async () => (await calls(page)).slice(before))
    .toEqual([
      ['take', 'mine'],
      ['here', local.id, 'D:\\工作\\远程'],
      ['answer', 'mine', { status: 'opened' }],
    ]);
});
