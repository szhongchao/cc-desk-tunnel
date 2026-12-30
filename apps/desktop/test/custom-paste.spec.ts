// [custom] The paste button of the empty message box (CustomPaste.tsx).
import { test, expect, _electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { PROTOCOL_VERSION } from '@cc-desk-tunnel/protocol';
import type { Session } from '@cc-desk-tunnel/protocol';
import { connectionArgs, signInWindow, screenshots } from './helpers.ts';

const button = (page: Page) => page.locator('.custom-paste');

test('Electron: the button pastes the clipboard into the empty box', async () => {
  test.skip(process.platform !== 'win32', 'Windows desktop test');
  test.slow();
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && name !== 'ELECTRON_RUN_AS_NODE') env[name] = value;
  const profile = resolve('.local/ui-test/profile-custom-paste');
  rmSync(profile, { recursive: true, force: true });
  const application = await _electron.launch({
    args: [resolve('apps/desktop'), '--smoke-test', '--lang=zh-CN', ...connectionArgs(profile)],
    env,
  });
  // The clipboard is the user's: its text is put back afterwards.
  const before = await application.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await application.firstWindow();
    const page = await signInWindow(application);
    const repository = resolve('.');
    await application.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [folder],
      })) as typeof dialog.showOpenDialog;
    }, repository);
    await page.getByRole('button', { name: '添加项目', exact: true }).click();
    await page.getByRole('button', { name: `新建会话 · ${repository}`, exact: true }).click();
    const box = page.getByRole('textbox', { name: '消息' });
    await expect(button(page)).toHaveText('粘贴');
    await page.screenshot({ path: resolve(screenshots, 'custom-paste.png') });
    await application.evaluate(({ clipboard }) => clipboard.writeText('第一行\r\n第二行'));
    await button(page).click();
    await expect(box).toHaveText('第一行第二行');
    await expect(box.locator('br')).toHaveCount(1);
    await expect(box).toBeFocused();
    await expect(button(page)).toHaveCount(0);
    // Nothing was sent; typing goes on after what was pasted, and an emptied box has the button again.
    await expect(page.locator('.message.user')).toHaveCount(0);
    await page.keyboard.type('！');
    await expect(box).toHaveText('第一行第二行！');
    await box.fill('');
    await expect(button(page)).toBeVisible();
  } finally {
    await application
      .evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
      .catch(() => {});
    await application.close();
  }
});

// A page in a browser, whose clipboard gives `text`, refuses (null), or is not offered (undefined).
async function open(page: Page, text: string | null | undefined) {
  await page.addInitScript(
    ({ text, offered }) => {
      Object.defineProperty(navigator, 'clipboard', {
        value: offered
          ? {
              readText: async () => {
                if (text === null) throw new Error('denied');
                return text;
              },
            }
          : undefined,
      });
    },
    { text: text ?? null, offered: text !== undefined },
  );
  const now = new Date().toISOString();
  const session: Session = {
    id: randomUUID(),
    title: '粘贴测试',
    autoTitle: false,
    projectPath: 'D:\\work\\demo',
    permissionMode: 'auto',
    model: null,
    effort: null,
    createdAt: now,
    updatedAt: now,
    activeRun: null,
  };
  await page.routeWebSocket('ws://127.0.0.1:18931/ws', (route) => {
    const reply = (value: unknown) => route.send(JSON.stringify(value));
    route.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === 'device') return;
      if (message.type === 'auth')
        return reply({
          type: 'ready',
          protocolVersion: PROTOCOL_VERSION,
          serverDeviceId: '00000000-0000-4000-8000-000000000001',
          version: '0.0.1',
          connectionId: randomUUID(),
          adapter: 'claude-code',
          projects: [],
          sessions: [session],
        });
      if (message.type === 'session.subscribe')
        reply({
          type: 'session.snapshot',
          requestId: message.requestId,
          session,
          mode: 'replace',
          firstSequence: 0,
          lastSequence: 0,
          hasEarlier: false,
          events: [],
        });
      reply({ type: 'response', requestId: message.requestId, ok: true });
    });
  });
  await page.goto('/');
  await page.getByLabel('服务地址', { exact: true }).fill('ws://127.0.0.1:18931/ws');
  await page
    .getByLabel('服务凭据', { exact: true })
    .fill('test-only-custom-paste-token-with-length');
  await page.getByRole('button', { name: '连接', exact: true }).click();
  const expand = page.getByRole('button', { name: '展开会话列表', exact: true });
  if (await expand.isVisible()) await expand.click();
  await page
    .locator('.session-row')
    .filter({ hasText: session.title })
    .locator('.session-select')
    .click();
  const box = page.getByRole('textbox', { name: '消息' });
  await expect(box).toBeEnabled();
  return box;
}

test('a browser puts the text of the clipboard in the box', async ({ page }) => {
  const box = await open(page, '第一行\r\n第二行');
  await button(page).click();
  await expect(box).toHaveValue('第一行\n第二行');
  await expect(box).toBeFocused();
  await expect(button(page)).toHaveCount(0);
});

test('a browser that refuses says so', async ({ page }) => {
  const box = await open(page, null);
  await button(page).click();
  await expect(button(page)).toHaveText('无法读取剪贴板');
  await expect(box).toHaveValue('');
  await expect(button(page)).toHaveText('粘贴');
});

test('an empty clipboard is said to be empty', async ({ page }) => {
  await open(page, '');
  await button(page).click();
  await expect(button(page)).toHaveText('剪贴板里没有文本');
});

test('there is no button where the browser offers no clipboard', async ({ page }) => {
  await open(page, undefined);
  await expect(button(page)).toHaveCount(0);
});
