// [custom] The proxy to the service in the settings.
import { test, expect, _electron } from '@playwright/test';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { endStrays, screenshots } from './helpers.ts';

test('Electron: the proxy is set before signing in, tested, and kept without showing its password', async () => {
  test.setTimeout(90_000);
  const profile = resolve('.local/ui-test/profile-custom-proxy');
  rmSync(profile, { recursive: true, force: true });
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  const asked: string[] = [];
  const proxy = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', (data) => {
      asked.push(String(data));
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const { port } = proxy.address() as AddressInfo;
  const application = await _electron.launch({
    args: [resolve('apps/desktop'), '--smoke-test', '--lang=zh-CN', `--user-data-dir=${profile}`],
    env,
  });
  try {
    const page = await application.firstWindow();
    const remote = page.getByRole('button', { name: '远程代理', exact: true });
    await page.getByLabel('服务地址').waitFor();
    if (await remote.isVisible()) await remote.click();
    await page.getByLabel('服务地址').fill('wss://vps.example/ws');
    await page.getByLabel('服务凭据').fill('x'.repeat(40));
    await page.getByRole('button', { name: /本机设置/ }).click();
    const open = () =>
      page
        .getByRole('navigation', { name: '设置分类' })
        .getByRole('button', { name: '连接', exact: true })
        .click();
    await open();
    const form = page.getByRole('form', { name: '连接代理' });
    await form.getByRole('switch', { name: '通过代理连接服务端' }).click();
    await form.getByRole('button', { name: '保存代理设置', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('请填写正确的代理地址');
    await form.getByLabel('代理地址').fill('127.0.0.1');
    await form.getByLabel('代理端口').fill(String(port));
    await form.getByLabel('代理用户名').fill('me');
    await form.getByLabel('代理密码').fill('secret');
    await form.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('拒绝了登录');
    expect(asked[0]).toContain('CONNECT vps.example:443 HTTP/1.1');
    expect(asked[0]).toContain(`Basic ${Buffer.from('me:secret').toString('base64')}`);
    await form.getByRole('button', { name: '保存代理设置', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('已保存，下次连接时生效');
    await form.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(screenshots, 'custom-proxy.png') });
    expect(JSON.parse(readFileSync(resolve(profile, 'custom-proxy.json'), 'utf8'))).toEqual({
      enabled: true,
      protocol: 'http',
      host: '127.0.0.1',
      port,
      username: 'me',
      password: 'secret',
    });
    // Shown again without the password.
    await page.getByRole('button', { name: '常规', exact: true }).click();
    await open();
    await expect(form.getByLabel('代理端口')).toHaveValue(String(port));
    await expect(form.getByLabel('代理密码')).toHaveValue('');
    await expect(form.getByLabel('代理密码')).toHaveAttribute('placeholder', '已保存，留空则不变');
    // Signing in goes through it, and is refused in its words.
    await page.getByRole('button', { name: '返回登录', exact: true }).first().click();
    asked.length = 0;
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('拒绝了登录', { timeout: 30_000 });
    expect(asked[0]).toContain('CONNECT vps.example:443');
  } finally {
    await application.close().catch(() => {});
    endStrays(profile);
    proxy.close();
  }
});
