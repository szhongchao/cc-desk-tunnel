// [custom] The model button says what the default model and effort stand for.
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { PROTOCOL_VERSION } from '@cc-desk-tunnel/protocol';
import type { Effort, EventPayload, Session } from '@cc-desk-tunnel/protocol';

test('the default model is named at once and the default effort once the session has run', async ({
  page,
}) => {
  const now = new Date().toISOString();
  const session: Session = {
    id: randomUUID(),
    title: '默认模型测试',
    autoTitle: false,
    projectPath: 'D:\\work\\demo',
    permissionMode: 'auto',
    model: null,
    effort: null,
    createdAt: now,
    updatedAt: now,
    activeRun: null,
  };
  const runId = randomUUID();
  const event = (sequence: number, payload: EventPayload) => ({
    sessionId: session.id,
    runId,
    sequence,
    createdAt: now,
    payload,
  });
  const levels: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
  const row = {
    source: 'native' as const,
    supportedEffortLevels: levels,
    resolvedModel: 'claude-opus-5-6',
  };
  let push = (_value: unknown) => {};
  await page.routeWebSocket('ws://127.0.0.1:18932/ws', (route) => {
    const reply = (value: unknown) => route.send(JSON.stringify(value));
    push = reply;
    route.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === 'device') return;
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
        });
        return;
      }
      if (message.type === 'session.subscribe')
        reply({
          type: 'session.snapshot',
          requestId: message.requestId,
          session,
          mode: 'replace',
          firstSequence: 1,
          lastSequence: 1,
          hasEarlier: false,
          events: [
            event(1, {
              type: 'native.capabilities',
              account: {},
              commands: [],
              models: [
                {
                  ...row,
                  value: 'default',
                  displayName: 'Default (recommended)',
                  description: 'Opus 5.6 · For complex work and everyday tasks',
                },
                { ...row, value: 'opus', displayName: 'Opus 5.6', description: 'For work' },
              ],
            } as EventPayload),
          ],
        });
      if (message.type === 'session.configure') {
        if (message.model !== undefined) session.model = message.model;
        if (message.effort !== undefined) session.effort = message.effort;
        reply({ type: 'session.updated', session });
      }
      reply({ type: 'response', requestId: message.requestId, ok: true });
    });
  });
  await page.goto('/');
  await page.getByLabel('服务地址', { exact: true }).fill('ws://127.0.0.1:18932/ws');
  await page
    .getByLabel('服务凭据', { exact: true })
    .fill('test-only-default-model-token-long-enough');
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.locator('.session-select').filter({ hasText: session.title }).click();

  const trigger = page.getByRole('button', { name: '模型与推理强度', exact: true });
  await expect(trigger).toHaveText('Default[Opus 5.6](recommended)');
  push({
    type: 'session.event',
    event: event(2, {
      type: 'native.session',
      nativeSessionId: randomUUID(),
      model: 'claude-opus-5-6',
      version: '2.1.0',
      requestedEffort: null,
      effort: 'medium',
    }),
  });
  await expect(trigger).toHaveText('Default[Opus 5.6](recommended[中])');
  const name = trigger.locator('span');
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await trigger.click();
  await expect(page.locator('.effort-heading')).toContainText('默认[中]');
  await page.screenshot({ path: '.local/screenshots/custom-default-model.png' });
  await page.locator('.effort-ticks').getByRole('button', { name: '高', exact: true }).click();
  await expect(trigger).toHaveText('Default[Opus 5.6]高');
  await page.locator('.model-current').click();
  await expect(page.getByRole('option').first()).toHaveText('默认模型[Opus 5.6]');
  await page.getByRole('option', { name: 'Opus 5.6', exact: true }).click();
  await expect(trigger).toHaveText('Opus 5.6中');
  await page.setViewportSize({ width: 390, height: 844 });
  await trigger.click();
  await page.locator('.model-current').click();
  await page.getByRole('option').first().click();
  await expect(trigger).toHaveText('Def[Opus 5.6](rec[中])');
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '.local/screenshots/custom-default-model-narrow.png' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(trigger).toHaveText('Default[Opus 5.6](recommended[中])');
});
