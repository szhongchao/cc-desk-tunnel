// [custom] The question before a message runs in the desktop client.
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { PROTOCOL_VERSION } from '@cc-desk-tunnel/protocol';
import type { Session } from '@cc-desk-tunnel/protocol';

const MINUTE = 60_000;

// A native session whose last turn wrote a one-hour cache `minutes` ago; `terminal` puts a ccdt terminal at rest on it.
// `failSends` answers every message.send with an error; `busy` keeps a chat run going on the session. The turn's user
// message is `asked` minutes ago (by default when it ended), and `toolResult` puts a tool result between. Without
// `figures` the turn's figures are not among the events, only the model's answer. `resetIn` gives the account's
// five-hour quota, reset in that many minutes. Gives what the page sent.
async function open(
  page: Page,
  {
    minutes,
    terminal = false,
    failSends = false,
    busy = false,
    asked = minutes,
    toolResult,
    figures = true,
    resetIn,
  }: {
    minutes: number;
    terminal?: boolean;
    failSends?: boolean;
    busy?: boolean;
    asked?: number;
    toolResult?: number;
    figures?: boolean;
    resetIn?: number;
  },
) {
  const now = Date.now();
  await page.clock.install({ time: now });
  const at = (minutesAgo: number) => new Date(now - minutesAgo * MINUTE).toISOString();
  const runId = randomUUID();
  const session: Session = {
    id: randomUUID(),
    title: '延迟发送测试',
    autoTitle: false,
    projectPath: 'D:\\work\\demo',
    permissionMode: 'auto',
    model: null,
    effort: null,
    createdAt: at(minutes + 10),
    updatedAt: at(minutes),
    activeRun: terminal
      ? {
          id: randomUUID(),
          connectionId: randomUUID(),
          status: 'running',
          surface: 'terminal',
          activity: 'idle',
        }
      : busy
        ? { id: randomUUID(), connectionId: randomUUID(), status: 'running', surface: 'chat' }
        : null,
  };
  const sent: { type: string; [key: string]: unknown }[] = [];
  let push: (value: unknown) => void = () => {};
  await page.routeWebSocket('ws://127.0.0.1:18931/ws', (route) => {
    const reply = (value: unknown) => route.send(JSON.stringify(value));
    push = reply;
    let sequence = 0;
    const event = (createdAt: string, payload: unknown) => ({
      sessionId: session.id,
      runId,
      sequence: ++sequence,
      createdAt,
      payload,
    });
    route.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === 'device') return;
      sent.push(message);
      if (message.type === 'auth') {
        reply({
          type: 'ready',
          protocolVersion: PROTOCOL_VERSION,
          serverDeviceId: '00000000-0000-4000-8000-000000000001',
          version: '0.0.1',
          connectionId: randomUUID(),
          adapter: 'claude-code',
          projects: [],
          sessions: [session],
          ...(resetIn === undefined
            ? {}
            : {
                quota: {
                  rateLimits: {
                    available: true,
                    measuredAt: at(1),
                    windows: [{ name: 'five_hour', utilization: 100, resetsAt: at(-resetIn) }],
                  },
                },
              }),
        });
        return;
      }
      if (message.type === 'session.subscribe') {
        const ended = at(minutes);
        const events = [
          event(at(asked), {
            type: 'message.user',
            messageId: randomUUID(),
            text: '你好',
            scenario: 'chat',
          }),
          ...(toolResult === undefined
            ? []
            : [
                event(at(toolResult), {
                  type: 'tool.result',
                  toolId: 'tool-1',
                  status: 'completed',
                  output: 'ok',
                  exitCode: 0,
                }),
              ]),
          figures
            ? event(ended, {
                type: 'native.metrics',
                context: {
                  model: 'claude-opus-5-5',
                  usedTokens: 20_000,
                  windowTokens: 1_000_000,
                  percentage: 2,
                  measuredAt: ended,
                  categories: [],
                },
                usage: null,
                cacheTtl: '1h',
              })
            : event(ended, { type: 'text.delta', messageId: randomUUID(), text: '好的' }),
        ];
        reply({
          type: 'session.snapshot',
          requestId: message.requestId,
          session,
          mode: 'replace',
          firstSequence: 1,
          lastSequence: sequence,
          hasEarlier: false,
          events,
        });
      }
      if (failSends && message.type === 'message.send') {
        reply({ type: 'response', requestId: message.requestId, ok: false, message: '会话正忙' });
        return;
      }
      reply({ type: 'response', requestId: message.requestId, ok: true });
    });
  });
  await page.goto('/');
  await page.getByLabel('服务地址', { exact: true }).fill('ws://127.0.0.1:18931/ws');
  await page
    .getByLabel('服务凭据', { exact: true })
    .fill('test-only-custom-send-token-with-length');
  await page.getByRole('button', { name: '连接', exact: true }).click();
  const expand = page.getByRole('button', { name: '展开会话列表', exact: true });
  if (await expand.isVisible()) await expand.click();
  await page
    .locator('.session-row')
    .filter({ hasText: session.title })
    .locator('.session-select')
    .click();
  return { sent, session, push: (value: unknown) => push(value) };
}

const box = (page: Page) => page.getByRole('textbox', { name: '消息' });
const sends = (sent: { type: string; [key: string]: unknown }[], type = 'message.send') =>
  sent.filter((message) => message.type === type);

test('without a ccdt terminal, sending asks first; cancel keeps the draft, confirm sends', async ({
  page,
}) => {
  const { sent } = await open(page, { minutes: 5 });
  await box(page).fill('第一条');
  await box(page).press('Enter');
  const dialog = page.locator('dialog[open]').filter({ hasText: '将在桌面客户端中执行' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(box(page)).toHaveText('第一条');
  expect(sends(sent)).toHaveLength(0);
  await box(page).press('Enter');
  await dialog.getByRole('button', { name: '确认', exact: true }).click();
  await expect.poll(() => sends(sent).length).toBe(1);
});

test('quiet for ten minutes confirms and stops asking until the ten minutes are over', async ({
  page,
}) => {
  const { sent } = await open(page, { minutes: 5 });
  const dialog = page.locator('dialog[open]').filter({ hasText: '将在桌面客户端中执行' });
  await box(page).fill('一');
  await box(page).press('Enter');
  await dialog.getByRole('button', { name: '静默十分钟（确认）', exact: true }).click();
  await expect.poll(() => sends(sent).length).toBe(1);
  await box(page).fill('二');
  await box(page).press('Enter');
  await expect.poll(() => sends(sent).length).toBe(2);
  await expect(dialog).toHaveCount(0);
  await page.clock.fastForward('10:01');
  await box(page).fill('三');
  await box(page).press('Enter');
  await expect(dialog).toBeVisible();
});

test('with a ccdt terminal open, the message goes to it without asking', async ({ page }) => {
  const { sent } = await open(page, { minutes: 5, terminal: true });
  await box(page).fill('给终端');
  await box(page).press('Enter');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
  await expect(
    page.locator('dialog[open]').filter({ hasText: '将在桌面客户端中执行' }),
  ).toHaveCount(0);
});
