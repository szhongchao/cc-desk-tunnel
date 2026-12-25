// [custom] Before a message goes to a session that no ccdt terminal holds, the user is told it will run in the desktop
// client (through the Agent SDK) and may cancel. "Quiet for ten minutes" confirms and stops asking, in every session of
// this window, for ten minutes; the moment is kept in localStorage so that a reload does not ask again.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from './i18n.ts';
import { Modal } from './ui.tsx';

const QUIET_KEY = 'ccdt.custom.desktopRunQuietUntil';
const QUIET_MS = 10 * 60_000;

function quietNow() {
  const until = Number(localStorage.getItem(QUIET_KEY));
  return Number.isFinite(until) && Date.now() < until;
}

export function useDesktopRunConfirm() {
  const [asking, setAsking] = useState(false);
  const pending = useRef<((answer: boolean) => void) | null>(null);
  // A dialog left open when the window goes away counts as cancelled.
  useEffect(() => () => pending.current?.(false), []);
  const confirm = useCallback((): Promise<boolean> => {
    if (quietNow()) return Promise.resolve(true);
    // A second question while one is open replaces it; the first is cancelled.
    pending.current?.(false);
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setAsking(true);
    });
  }, []);
  const answer = (value: boolean, quiet = false) => {
    if (quiet) localStorage.setItem(QUIET_KEY, String(Date.now() + QUIET_MS));
    const resolve = pending.current;
    pending.current = null;
    setAsking(false);
    resolve?.(value);
  };
  const dialog = asking ? <DesktopRunDialog answer={answer} /> : null;
  return { confirm, dialog };
}

function DesktopRunDialog({ answer }: { answer: (value: boolean, quiet?: boolean) => void }) {
  const t = useT();
  return (
    <Modal title={t('custom:desktopRun.title')} onClose={() => answer(false)}>
      <div className="dialog-form">
        <p>{t('custom:desktopRun.body')}</p>
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={() => answer(false)}>
            {t('common:cancel')}
          </button>
          <button type="button" className="button primary" autoFocus onClick={() => answer(true)}>
            {t('custom:desktopRun.confirm')}
          </button>
          <button
            type="button"
            className="button secondary"
            title={t('custom:desktopRun.quietHint')}
            onClick={() => answer(true, true)}
          >
            {t('custom:desktopRun.quiet')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
