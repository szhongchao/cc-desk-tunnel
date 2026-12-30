// [custom] Opening a session's ccdt terminal on the computer the session is on, from another one: the menu of the
// "SDK" chip above the message box, the item of the session menu, and answering when another computer asks this one.
// The two desktop clients talk through electron/custom-remote-ccdt.cjs.
import { useEffect, useRef, useState } from 'react';
import { AppWindow, MonitorUp } from 'lucide-react';
import type { Session } from '@cc-desk-tunnel/protocol';
import type { ProxyClient } from './client.ts';
import { deviceName } from './device.ts';
import { useT } from './i18n.ts';
import { Menu } from './ui.tsx';
import type { MenuItem, MenuPosition } from './ui.tsx';

export type CcdtOpened =
  { status: 'opened' | 'missing' } | { status: 'outdated'; installed: string };
export type RemoteCcdtResult = CcdtOpened | { status: 'failed'; error: string };
export type RemoteCcdt = {
  open: (deviceId: string, sessionId: string) => Promise<RemoteCcdtResult>;
  take: (id: string) => Promise<boolean>;
  answer: (id: string, result: RemoteCcdtResult) => Promise<void>;
  onRequest: (callback: (request: { id: string; sessionId: string }) => void) => () => void;
};

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useRemoteCcdt({
  client,
  connected,
  onThis,
  openHere,
  setError,
}: {
  client: ProxyClient;
  connected: boolean;
  onThis: (session: Session) => boolean;
  // Opens a session of this computer in ccdt, here.
  openHere: (session: Session) => Promise<CcdtOpened>;
  setError: (error: string | null) => void;
}) {
  const t = useT();
  // The session whose terminal is being opened on its computer.
  const [opening, setOpening] = useState<string | null>(null);
  const latest = useRef({ onThis, openHere });
  latest.current = { onThis, openHere };

  // Every connection's client on this computer hears of a request; the one whose service has the session takes it.
  useEffect(() => {
    if (!connected) return;
    const remote = window.desktop?.remoteCcdt;
    return remote?.onRequest(({ id, sessionId }) => {
      const session = client.state.sessions.find((item) => item.id === sessionId);
      if (!session || !latest.current.onThis(session)) return;
      void (async () => {
        if (!(await remote.take(id))) return;
        const result = await latest.current
          .openHere(session)
          .catch((error): RemoteCcdtResult => ({ status: 'failed', error: said(error) }));
        await remote.answer(id, result);
      })().catch((error) => console.error('Remote ccdt request', error));
    });
  }, [client, connected]);

  async function open(session: Session, name: string) {
    setError(null);
    setOpening(session.id);
    try {
      const result = await window.desktop!.remoteCcdt!.open(session.device!.id, session.id);
      if (result.status === 'missing') setError(t('custom:remoteCcdt.missing', { name }));
      else if (result.status === 'outdated')
        setError(t('custom:remoteCcdt.outdated', { name, installed: result.installed }));
      else if (result.status === 'failed')
        setError(t('custom:remoteCcdt.failed', { name, error: result.error }));
    } catch (error) {
      setError(t('custom:remoteCcdt.failed', { name, error: said(error) }));
    } finally {
      setOpening(null);
    }
  }

  // `disabled`: what keeps the session from being opened in ccdt on any computer.
  function item(session: Session, disabled: boolean): MenuItem {
    const { devices, serverDeviceId } = client.state;
    const device = session.device;
    const name = device ? deviceName(t, device, serverDeviceId) : '';
    const here = onThis(session);
    const service = device?.id === serverDeviceId;
    const online = devices.some((one) => one.id === device?.id && one.ready);
    return {
      label: t('custom:remoteCcdt.action'),
      icon: <MonitorUp />,
      detail: here
        ? t('custom:remoteCcdt.here')
        : service
          ? t('custom:remoteCcdt.service')
          : !online
            ? t('custom:remoteCcdt.offline', { name })
            : opening === session.id
              ? t('custom:remoteCcdt.opening', { name })
              : t('custom:remoteCcdt.detail', { name }),
      disabled: disabled || here || service || !online || !!opening || !window.desktop?.remoteCcdt,
      run: () => void open(session, name),
    };
  }
  return { item };
}

// The chip that says the session runs in this app through the SDK, here a button with the ways to open it in ccdt.
export function SdkChip({ items }: { items: MenuItem[] }) {
  const t = useT();
  const [menu, setMenu] = useState<MenuPosition | null>(null);
  const title = t('session:composer.surfaceSdk');
  return (
    <>
      <button
        type="button"
        className="chip surface-chip sdk"
        title={title}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setMenu({ x: box.left, y: box.top - 6, above: true });
        }}
      >
        <AppWindow />
        <span>SDK</span>
      </button>
      {menu && <Menu {...menu} label={title} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}
