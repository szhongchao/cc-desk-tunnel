// [custom] What a new session starts with (src/CustomNewSession.ts).
import { test, expect } from '@playwright/test';
import { login } from './helpers.ts';

test('a new session starts with Opus 5.6 at medium effort', async ({ page }) => {
  const sent: { type: string; model?: string; effort?: string }[] = [];
  const kept: unknown[] = [];
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(String(payload))));
    socket.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'session.updated') kept.push(message.session);
    });
  });
  await page.goto('/');
  await login(page);
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  await page.getByLabel('本机项目目录').fill('D:\\work\\custom-new-session');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await page
    .getByRole('button', { name: '新建会话 · D:\\work\\custom-new-session', exact: true })
    .click();
  await expect
    .poll(() => sent.find((message) => message.type === 'session.configure'))
    .toMatchObject({ model: 'claude-opus-5-6', effort: 'medium' });
  expect(sent.filter((message) => message.type === 'session.create')).toHaveLength(1);
  // The service keeps them with the session (its simulation has no model menu to look at).
  await expect
    .poll(() => kept.at(-1))
    .toMatchObject({ model: 'claude-opus-5-6', effort: 'medium' });
});
