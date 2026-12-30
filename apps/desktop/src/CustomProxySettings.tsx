// [custom] The proxy this computer reaches the service through (electron/custom-proxy.cjs), on the connection page of
// the settings. The sign-in window has that page too, so a proxy can be set before the first connection.
import { useEffect, useState } from 'react';
import type { Phrase } from '@cc-desk-tunnel/protocol';
import { say, useT } from './i18n.ts';
import { SettingText, Switch } from './ui.tsx';

export type CustomProxy = {
  enabled: boolean;
  protocol: 'http' | 'socks5';
  host: string;
  port: number | null;
  username: string;
  // The password itself never reaches the page.
  hasPassword: boolean;
  // Why the settings kept cannot be read, while no connection can be made with them.
  problem?: Phrase;
};
// Without `password` the one kept stays.
export type CustomProxyInput = Omit<CustomProxy, 'hasPassword' | 'problem'> & { password?: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function CustomProxySettings({ url }: { url: string }) {
  const t = useT();
  const api = window.desktop?.customProxy;
  const [form, setForm] = useState<CustomProxy | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    void api?.load().then(
      (value) => {
        setForm(value);
        if (value.problem) setError(say(value.problem));
      },
      (failure) => setError(message(failure)),
    );
  }, [api]);
  if (!api || !form) return error ? <p className="error-text">{error}</p> : null;
  const change = (values: Partial<CustomProxy>) => {
    setForm({ ...form, ...values });
    setNote('');
    setSaved(false);
  };
  const input = (): CustomProxyInput => ({
    enabled: form.enabled,
    protocol: form.protocol,
    host: form.host,
    port: form.port,
    username: form.username,
    ...(password ? { password } : {}),
  });
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNote('');
    try {
      await task();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }
  const signedIn = !window.desktop?.boot?.launcher;
  return (
    <>
      <h2 className="page-heading">{t('custom:proxy.heading')}</h2>
      <p className="muted page-section-note">{t('custom:proxy.intro')}</p>
      <form
        className="settings-list card"
        aria-label={t('custom:proxy.heading')}
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            setForm(await api.save(input()));
            setPassword('');
            setSaved(true);
            setNote(t(signedIn ? 'custom:proxy.saved' : 'custom:proxy.savedSignIn'));
          });
        }}
      >
        <div className="setting-row">
          <SettingText title={t('custom:proxy.enabled')} detail={t('custom:proxy.enabledDetail')} />
          <Switch
            label={t('custom:proxy.enabled')}
            checked={form.enabled}
            onChange={(enabled) => change({ enabled })}
          />
        </div>
        <label>
          <SettingText title={t('custom:proxy.protocol')} />
          <select
            aria-label={t('custom:proxy.protocol')}
            value={form.protocol}
            onChange={({ target }) =>
              change({ protocol: target.value === 'socks5' ? 'socks5' : 'http' })
            }
          >
            <option value="http">HTTP</option>
            <option value="socks5">SOCKS5</option>
          </select>
        </label>
        <label>
          <SettingText title={t('custom:proxy.host')} />
          <input
            aria-label={t('custom:proxy.host')}
            placeholder="127.0.0.1"
            spellCheck={false}
            value={form.host}
            onChange={({ target }) => change({ host: target.value })}
          />
        </label>
        <label>
          <SettingText title={t('custom:proxy.port')} />
          <input
            aria-label={t('custom:proxy.port')}
            placeholder="7890"
            type="number"
            min={1}
            max={65535}
            value={form.port ?? ''}
            onChange={({ target }) =>
              change({ port: target.value === '' ? null : Number(target.value) })
            }
          />
        </label>
        <label>
          <SettingText title={t('custom:proxy.username')} detail={t('custom:proxy.optional')} />
          <input
            aria-label={t('custom:proxy.username')}
            autoComplete="off"
            spellCheck={false}
            value={form.username}
            onChange={({ target }) => change({ username: target.value })}
          />
        </label>
        <label>
          <SettingText
            title={t('custom:proxy.password')}
            detail={t('custom:proxy.passwordDetail')}
          />
          <input
            aria-label={t('custom:proxy.password')}
            type="password"
            autoComplete="new-password"
            disabled={!form.username}
            placeholder={form.hasPassword && form.username ? t('custom:proxy.passwordKept') : ''}
            value={form.username ? password : ''}
            onChange={({ target }) => {
              setPassword(target.value);
              change({});
            }}
          />
        </label>
        <div className="setting-row">
          <div className="setting-actions">
            <button type="submit" className="button" disabled={busy}>
              {t('custom:proxy.save')}
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const ms = await api.test(input(), url);
                  setNote(t('custom:proxy.tested', { ms }));
                })
              }
            >
              {t('custom:proxy.test')}
            </button>
            {saved && signedIn && (
              <button
                type="button"
                className="button"
                disabled={busy}
                title={t('custom:proxy.reconnectDetail')}
                onClick={() =>
                  void run(async () => {
                    setSaved(false);
                    await api.reconnect();
                  })
                }
              >
                {t('custom:proxy.reconnect')}
              </button>
            )}
          </div>
        </div>
      </form>
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
