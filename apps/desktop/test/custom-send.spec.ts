// [custom] The question before a message runs in the desktop client, and delayed send.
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
// five-hour quota, reset in that many minutes. The context holds `tokens` of a `window`, and `minTokens` is the least
// the service's idle compaction is set to. Gives what the page sent.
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
    tokens = 200_000,
    window = 1_000_000,
    minTokens = 100_000,
  }: {
    minutes: number;
    terminal?: boolean;
    failSends?: boolean;
    busy?: boolean;
    asked?: number;
    toolResult?: number;
    figures?: boolean;
    resetIn?: number;
    tokens?: number;
    window?: number;
    minTokens?: number;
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
                  usedTokens: tokens,
                  windowTokens: window,
                  percentage: Math.round((tokens / window) * 100),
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
      if (message.type === 'compaction.get') {
        reply({
          type: 'compaction.state',
          requestId: message.requestId,
          values: { enabled: false, afterMinutes: 50, minTokens },
        });
        return;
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

// The menu's item before the cache lapses, that goes once or that repeats.
const cacheItem = (page: Page, repeats = false) =>
  page
    .getByRole('menuitem', { name: /缓存失效前\d+分钟/ })
    .filter(repeats ? { hasText: '（重复）' } : { hasNotText: '（重复）' });

// Picks the cache's menu item with Shift held and answers the dialog it opens with a number of minutes.
async function minutes(page: Page, count: number, repeats = false) {
  await cacheItem(page, repeats).click({ modifiers: ['Shift'] });
  await page.getByRole('spinbutton').fill(String(count));
  await page.getByRole('button', { name: '确定', exact: true }).click();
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

test('delayed send goes out the chosen minutes before the cache lapses', async ({ page }) => {
  // The cache was written 50 minutes ago and lapses in 10.
  const { sent } = await open(page, { minutes: 50, terminal: true });
  await box(page).fill('稍后发送');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 5);
  const bar = page.locator('.delayed-send-bar');
  await expect(bar).toContainText('缓存');
  await expect(bar).toContainText('稍后发送');
  await expect(box(page)).toHaveText('');
  await page.clock.fastForward('04:30');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await page.clock.fastForward('00:40');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
  expect(sends(sent, 'terminal.send')[0].text).toBe('稍后发送');
  await expect(bar).toHaveCount(0);
});

test('a delayed message the service refuses is not tried again and comes back at once', async ({
  page,
}) => {
  const { sent } = await open(page, { minutes: 50, failSends: true });
  await box(page).fill('发不出去');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 5);
  await page
    .locator('dialog[open]')
    .filter({ hasText: '将在桌面客户端中执行' })
    .getByRole('button', { name: '确认', exact: true })
    .click();
  const bar = page.locator('.delayed-send-bar');
  await expect(bar).toBeVisible();
  await page.clock.fastForward('05:10');
  await expect.poll(() => sends(sent).length).toBe(1);
  await expect(bar).toHaveCount(0);
  await expect(box(page)).toHaveText('发不出去');
  await page.clock.fastForward('01:00');
  expect(sends(sent)).toHaveLength(1);
});

test('a delayed message the session cannot take until 2 minutes before the cache lapses comes back', async ({
  page,
}) => {
  const { sent } = await open(page, { minutes: 50, busy: true });
  await box(page).fill('一直在忙');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 5);
  const confirm = page.locator('dialog[open]').filter({ hasText: '将在桌面客户端中执行' });
  if (await confirm.isVisible())
    await confirm.getByRole('button', { name: '确认', exact: true }).click();
  const bar = page.locator('.delayed-send-bar');
  await page.clock.fastForward('05:10');
  await expect(bar).toContainText('正在等待');
  await page.clock.fastForward('03:00');
  await expect(bar).toHaveCount(0);
  await expect(box(page)).toHaveText('一直在忙');
  expect(sends(sent)).toHaveLength(0);
});

test('cancel puts the delayed message back in the box', async ({ page }) => {
  await open(page, { minutes: 50, terminal: true });
  await box(page).fill('先不发');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 3);
  await page.locator('.delayed-send-bar').getByRole('button', { name: '取消并放回输入框' }).click();
  await expect(box(page)).toHaveText('先不发');
});

test('a later turn that writes the cache again moves the delayed message later', async ({
  page,
}) => {
  // The cache lapses in 10 minutes; the message is set for 5 minutes before, in 5 minutes.
  const { sent, session, push } = await open(page, { minutes: 50, terminal: true });
  await box(page).fill('跟着缓存走');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 5);
  const bar = page.locator('.delayed-send-bar');
  await expect(bar).toBeVisible();
  const before = await bar.innerText();
  // The ccdt terminal works on a turn for a minute and comes back to rest: the cache is now an hour from then.
  const run = session.activeRun!;
  push({
    type: 'session.updated',
    session: { ...session, activeRun: { ...run, activity: 'working' } },
  });
  await page.clock.fastForward('01:00');
  push({
    type: 'session.updated',
    session: { ...session, activeRun: { ...run, activity: 'idle' } },
  });
  await expect.poll(() => bar.innerText()).not.toBe(before);
  await page.clock.fastForward('05:00');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await expect(bar).toBeVisible();
  // 55 minutes after the turn, 5 before its cache lapses, it goes.
  await page.clock.fastForward('50:30');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
});

test('the cache is counted from the start of the turn’s last request: its last tool result, else its message', async ({
  page,
}) => {
  // The turn ended 50 minutes ago, but its last request went out with the tool result 52 minutes ago: the one-hour
  // cache lapses in 8 minutes, not 10, and 5 minutes before is in 3.
  const { sent } = await open(page, { minutes: 50, asked: 55, toolResult: 52, terminal: true });
  await box(page).fill('按最后一次请求算');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 5);
  await page.clock.fastForward('02:30');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await page.clock.fastForward('00:40');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
});

test('every request of a turn going on writes the cache again: the delayed message moves with it', async ({
  page,
}) => {
  // The cache lapses in 10 minutes; the message is set for 5 minutes before, in 5 minutes.
  const { sent, session, push } = await open(page, { minutes: 50, terminal: true });
  await box(page).fill('跟着请求走');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 5);
  const bar = page.locator('.delayed-send-bar');
  await expect(bar).toBeVisible();
  const before = await bar.innerText();
  // The ccdt terminal works on a long turn: 3 minutes in, a tool result goes back to the model and it answers. The
  // turn has not ended, but the cache now lasts an hour from that request.
  const run = session.activeRun!;
  push({
    type: 'session.updated',
    session: { ...session, activeRun: { ...run, activity: 'working' } },
  });
  await page.clock.fastForward('03:00');
  const now = new Date(await page.evaluate(() => Date.now())).toISOString();
  const event = (sequence: number, payload: unknown) => ({
    type: 'session.event',
    event: { sessionId: session.id, runId: randomUUID(), sequence, createdAt: now, payload },
  });
  push(
    event(100, {
      type: 'tool.result',
      toolId: 'tool-2',
      status: 'completed',
      output: 'ok',
      exitCode: 0,
    }),
  );
  push(event(101, { type: 'text.delta', messageId: randomUUID(), text: '继续' }));
  await expect.poll(() => bar.innerText()).not.toBe(before);
  push({
    type: 'session.updated',
    session: { ...session, activeRun: { ...run, activity: 'idle' } },
  });
  // Where it was set for (5 minutes in) it does not go.
  await page.clock.fastForward('03:00');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await expect(bar).toBeVisible();
  // 55 minutes after that request, 5 before its cache lapses, it goes.
  await page.clock.fastForward('52:30');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
});

test('without the figures of a finished turn among the events, the cache is taken to last an hour', async ({
  page,
}) => {
  // A long turn fills the page the window was given: its answer is there, no turn's figures. The request went out 50
  // minutes ago, so the cache lapses in 10 and 5 minutes before is in 5.
  const { sent } = await open(page, { minutes: 50, terminal: true, figures: false });
  await box(page).fill('没有缓存时长也能算');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 5);
  await page.clock.fastForward('04:30');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await page.clock.fastForward('00:40');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
});

test('a message set for a minute after the five-hour quota resets goes then, and does not follow the cache', async ({
  page,
}) => {
  // The quota resets in 30 minutes: the message goes in 31, though the cache lapses in 10.
  const { sent } = await open(page, { minutes: 50, terminal: true, resetIn: 30 });
  await box(page).fill('额度恢复后发送');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await page.getByRole('menuitem', { name: /5小时额度重置后1分钟（\d\d:\d\d）发送/ }).click();
  const bar = page.locator('.delayed-send-bar');
  await expect(bar).toContainText('5 小时额度重置后 1 分钟');
  await page.clock.fastForward('30:30');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await page.clock.fastForward('00:40');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
  expect(sends(sent, 'terminal.send')[0].text).toBe('额度恢复后发送');
});

test('a message set for a number of minutes from now goes then, even with no cache to go by', async ({
  page,
}) => {
  const { sent } = await open(page, { minutes: 70, terminal: true });
  await box(page).fill('二十分钟后发送');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  // The cache lapsed 10 minutes ago: only a set time can be picked.
  await expect(cacheItem(page)).toBeDisabled();
  await expect(cacheItem(page, true)).toBeDisabled();
  // The quota's reset is not known: its item asks for the minutes from now, Shift or not.
  await page.getByRole('menuitem', { name: /5小时额度重置后1分钟发送/ }).click();
  await expect(page.getByRole('spinbutton')).toHaveValue('50');
  await page.getByRole('spinbutton').fill('20');
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await expect(page.locator('.delayed-send-bar')).toContainText('20 分钟后');
  await page.clock.fastForward('19:30');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await page.clock.fastForward('00:40');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
});

test('with Shift the quota’s item asks for the minutes from now, starting with those until a minute after the reset', async ({
  page,
}) => {
  const { sent } = await open(page, { minutes: 50, terminal: true, resetIn: 30 });
  await box(page).fill('自定义时间');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await page
    .getByRole('menuitem', { name: /5小时额度重置后1分钟（\d\d:\d\d）发送/ })
    .click({ modifiers: ['Shift'] });
  await expect(page.getByRole('spinbutton')).toHaveValue('31');
  await page.getByRole('spinbutton').fill('15');
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await expect(page.locator('.delayed-send-bar')).toContainText('15 分钟后');
  await page.clock.fastForward('14:30');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await page.clock.fastForward('00:40');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
});

test('without Shift the cache’s item goes with its usual 10 minutes', async ({ page }) => {
  // The cache lapses in 30 minutes: 10 before is in 20.
  const { sent } = await open(page, { minutes: 30, terminal: true });
  await box(page).fill('默认十分钟');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await expect(page.getByRole('menuitem')).toHaveCount(3);
  await expect(cacheItem(page)).toContainText(/缓存失效前10分钟（\d\d:\d\d）发送/);
  await cacheItem(page).click();
  await expect(page.getByRole('spinbutton')).toHaveCount(0);
  await page.clock.fastForward('19:30');
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await page.clock.fastForward('00:40');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
});

test('a repeating message goes before every lapse of the cache until it is stopped', async ({
  page,
}) => {
  // The cache lapses in 30 minutes: 10 before is in 20.
  const { sent } = await open(page, { minutes: 30, terminal: true });
  await box(page).fill('保持缓存');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await expect(page.getByRole('menuitem').first()).toContainText(
    /缓存失效前10分钟（\d\d:\d\d）发送（重复）/,
  );
  await cacheItem(page, true).click();
  const bar = page.locator('.delayed-send-bar');
  await expect(bar).toContainText('重复发送');
  await expect(bar).toContainText('本轮已发送 0 次');
  await page.clock.fastForward('20:10');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
  await expect(bar).toContainText('本轮已发送 1 次');
  // It stays, set for 10 minutes before the hour its own send gave the cache: neither at once nor after its rest.
  await expect(bar).toContainText('重复发送');
  await page.clock.fastForward('01:30');
  await page.clock.fastForward('47:00');
  expect(sends(sent, 'terminal.send')).toHaveLength(1);
  await page.clock.fastForward('02:00');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(2);
  expect(sends(sent, 'terminal.send')[1].text).toBe('保持缓存');
  await expect(bar).toContainText('重复发送');
  await expect(bar).toContainText('本轮已发送 2 次');
  await bar.getByRole('button', { name: '停止重复并放回输入框' }).click();
  await expect(bar).toHaveCount(0);
  await expect(box(page)).toHaveText('保持缓存');
  await page.clock.fastForward('55:00');
  expect(sends(sent, 'terminal.send')).toHaveLength(2);
});

test('a repeating message rests for a minute after a send, however early it is set', async ({
  page,
}) => {
  // Set 59 minutes before the lapse of a cache that has all but its first moments left: due again a minute later.
  const { sent } = await open(page, { minutes: 0, terminal: true });
  await box(page).fill('不会连发');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 58, true);
  await page.clock.fastForward('02:05');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
  await page.clock.fastForward('00:50');
  expect(sends(sent, 'terminal.send')).toHaveLength(1);
  await page.clock.fastForward('01:20');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(2);
});

test('a repeating message waits out a long turn, and stops when a send is refused', async ({
  page,
}) => {
  const { sent, session, push } = await open(page, { minutes: 50, busy: true, failSends: true });
  await box(page).fill('等这一轮');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await minutes(page, 5, true);
  const confirm = page.locator('dialog[open]').filter({ hasText: '将在桌面客户端中执行' });
  await confirm.getByRole('button', { name: '确认', exact: true }).click();
  const bar = page.locator('.delayed-send-bar');
  // Past the time a message that goes once is given up.
  await page.clock.fastForward('09:00');
  await expect(bar).toBeVisible();
  push({ type: 'session.updated', session: { ...session, activeRun: null } });
  await expect(bar).toContainText('下一次');
  expect(sends(sent)).toHaveLength(0);
  await page.clock.fastForward('55:10');
  await expect.poll(() => sends(sent).length).toBe(1);
  await expect(bar).toHaveCount(0);
  await expect(box(page)).toHaveText('等这一轮');
});

test('a context below the least of the idle compaction setting does not start a send before the cache lapses', async ({
  page,
}) => {
  // 60K of a 200K window is 30%; the setting's 150K is 75% of it.
  const { push } = await open(page, {
    minutes: 30,
    terminal: true,
    resetIn: 30,
    tokens: 60_000,
    window: 200_000,
    minTokens: 150_000,
  });
  await box(page).fill('上下文太小');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  const words = '当前会话上下文占比低于 75%（现为 30%），暂不启动自动发送';
  for (const repeats of [false, true]) {
    await expect(cacheItem(page, repeats)).toBeDisabled();
    await expect(cacheItem(page, repeats)).toContainText(words);
  }
  // A set time does not depend on the cache, nor on the context.
  await expect(page.getByRole('menuitem', { name: /5小时额度重置后1分钟/ })).toBeEnabled();
  // The setting lowered, the context is large enough.
  push({
    type: 'compaction.state',
    requestId: randomUUID(),
    values: { enabled: false, afterMinutes: 50, minTokens: 50_000 },
  });
  await expect(cacheItem(page)).toBeEnabled();
  await expect(cacheItem(page, true)).toBeEnabled();
});

// The figures of a turn that just ended: its context holds `tokens` of a 1M window, and with `cached` it wrote a
// one-hour cache, its request going out now.
async function turn(
  page: Page,
  { session, push }: { session: Session; push: (value: unknown) => void },
  sequence: number,
  tokens: number,
  cached: boolean,
) {
  const now = new Date(await page.evaluate(() => Date.now())).toISOString();
  const event = (sequence: number, payload: unknown) =>
    push({
      type: 'session.event',
      event: { sessionId: session.id, runId: randomUUID(), sequence, createdAt: now, payload },
    });
  if (cached)
    event(sequence, {
      type: 'message.user',
      messageId: randomUUID(),
      text: '继续',
      scenario: 'chat',
    });
  event(sequence + 1, {
    type: 'native.metrics',
    context: {
      model: 'claude-opus-5-5',
      usedTokens: tokens,
      windowTokens: 1_000_000,
      percentage: Math.round(tokens / 10_000),
      measuredAt: now,
      categories: [],
    },
    usage: null,
    ...(cached ? { cacheTtl: '1h' } : {}),
  });
}

for (const repeats of [false, true])
  test(`a ${repeats ? 'repeating' : 'single'} message is held while the context is too small, and goes on once it is large again`, async ({
    page,
  }) => {
    const opened = await open(page, { minutes: 30, terminal: true });
    const { sent } = opened;
    await box(page).fill('压缩之后');
    await page.getByRole('button', { name: '延迟发送', exact: true }).click();
    await cacheItem(page, repeats).click();
    const bar = page.locator('.delayed-send-bar');
    await expect(bar).toBeVisible();
    await turn(page, opened, 100, 25_000, false);
    // Said at once, not only when it is due.
    const words = /上下文占比低于 10%（现为 2\.5%），缓存已经失效，不再发送/;
    await expect(bar).toContainText(words);
    // Neither sent nor given up, however long it lasts.
    await page.clock.fastForward('20:10');
    await page.clock.fastForward('20:00');
    await expect(bar).toContainText(words);
    await expect(box(page)).toHaveText('');
    expect(sends(sent, 'terminal.send')).toHaveLength(0);
    await page.getByRole('button', { name: /^通知/ }).click();
    await expect(page.getByText('延迟发送已暂停')).toHaveCount(1);
    await page.keyboard.press('Escape');
    // A turn makes the context large and writes the cache: 10 minutes before that one lapses is in 50.
    await turn(page, opened, 200, 150_000, true);
    await expect(bar).toContainText('自动发送'.slice(repeats ? 2 : 0));
    await expect(bar).not.toContainText('不再发送；上下文');
    await page.clock.fastForward('49:00');
    expect(sends(sent, 'terminal.send')).toHaveLength(0);
    await page.clock.fastForward('01:10');
    await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
    expect(sends(sent, 'terminal.send')[0].text).toBe('压缩之后');
  });

test('a held message whose context is large enough again waits for a cache when its own has lapsed', async ({
  page,
}) => {
  const opened = await open(page, { minutes: 30, terminal: true });
  const { sent, push } = opened;
  await box(page).fill('等新的缓存');
  await page.getByRole('button', { name: '延迟发送', exact: true }).click();
  await cacheItem(page).click();
  const bar = page.locator('.delayed-send-bar');
  await turn(page, opened, 100, 25_000, false);
  await expect(bar).toContainText('缓存已经失效，不再发送');
  await page.clock.fastForward('40:00');
  // The setting lowered below the context, with no turn to write a cache.
  push({
    type: 'compaction.state',
    requestId: randomUUID(),
    values: { enabled: false, afterMinutes: 50, minTokens: 20_000 },
  });
  await expect(bar).toContainText('会话下一轮写入缓存后自动重新启动');
  await page.clock.fastForward('01:00');
  await expect(bar).toBeVisible();
  expect(sends(sent, 'terminal.send')).toHaveLength(0);
  await turn(page, opened, 200, 30_000, true);
  await page.clock.fastForward('50:10');
  await expect.poll(() => sends(sent, 'terminal.send').length).toBe(1);
});
