// [custom] A button in the empty message box that pastes what is on the clipboard. The desktop window has the main
// process paste into the focused box, as its context menu does, so the page still never reads the clipboard and the
// text goes the way of Ctrl+V. A browser reads the text itself, which it offers only on a secure page (HTTPS or this
// computer) and may ask the user about; elsewhere there is no button.
import { useEffect, useRef, useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import { useT } from './i18n.ts';
import './CustomPaste.css';

export default function CustomPaste({
  disabled,
  focus,
  insert,
}: {
  disabled: boolean;
  focus: () => void;
  // Puts text read by the browser in the box.
  insert: (text: string) => void;
}) {
  const t = useT();
  // Why the last press put nothing in, shown for a moment in place of the label.
  const [problem, setProblem] = useState<'failed' | 'empty' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!window.desktop && !navigator.clipboard?.readText) return null;
  function report(what: 'failed' | 'empty') {
    setProblem(what);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setProblem(null), 2500);
  }
  async function paste() {
    try {
      if (window.desktop) {
        focus();
        await window.desktop.pasteClipboard();
        return;
      }
      const text = (await navigator.clipboard.readText()).replace(/\r\n?/g, '\n');
      if (text) insert(text);
      else report('empty');
      focus();
    } catch {
      report('failed');
    }
  }
  return (
    <button
      type="button"
      className="custom-paste"
      title={t('custom:paste.hint')}
      disabled={disabled}
      onClick={() => void paste()}
    >
      <ClipboardPaste />
      <span role={problem ? 'status' : undefined}>{t(`custom:paste.${problem ?? 'button'}`)}</span>
    </button>
  );
}
