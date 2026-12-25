// [custom] Delayed send: the draft of a session is kept and sent by itself a chosen number of minutes before the
// prompt cache of the session's last turn lapses, so that the message still reads the cache. Until 2 minutes before
// the cache lapses it is tried again whenever the session cannot take it yet (a run going on, a terminal busy, the
// connection down); after that it is not sent at all, and goes back into the message box with a notice. As a scheduled
// task's run, a send the service refuses is not tried again: it goes back at once, with the error in the notice.
//
// When the cache is written again (a later request of the session, during a turn or after it), the time to send moves
// on with it: exactly, from the events of the session being read; for another session, whose events this window does
// not follow, from the moment a turn of it ended (a chat run gone, a terminal back at rest) plus how long the cache
// lasted. It only ever moves later. Besides each new event, the cache of the session being read is worked out again
// once a minute.
//
// A message may instead go at a set time: a minute after the five-hour quota is reset, or a chosen number of minutes
// from now. That time does not move; the session not taking it then, it is tried again for 10 minutes, as a scheduled
// task's run is, and then goes back into the message box.
//
// A message set before the cache lapses may repeat: once sent it stays, set as long before that send's own cache lapses,
// until the user stops it or a send fails. It rests for a minute after each send, so that it never goes twice at once.
// How many times it has gone since it was set is kept with it and shown above the message box.
//
// Either of those that go before the cache lapses needs a context worth keeping cached: one as large as the service's
// idle compaction asks for ("at least" in the settings), below which writing the cache anew costs little. One cannot be
// set with less. One already set is held as soon as the context is read as less (a compaction, say): it stays above the
// message box, saying so, and is neither sent nor given up. It goes on by itself once the context is large enough again
// and the session has a cache that has not lapsed.
//
// The window keeps the messages (localStorage), so they go on after a reload; they are sent only while this window
// is open and connected.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Clock } from 'lucide-react';
import type { AccountQuota, IdleCompaction, Session, SessionEvent } from '@cc-desk-tunnel/protocol';
import type { DraftStore } from './drafts.ts';
import { localeOf, useT } from './i18n.ts';
import type { T } from './i18n.ts';
import { IconButton, Menu, Modal } from './ui.tsx';
import type { MenuPosition } from './ui.tsx';

const MINUTE = 60_000;
// Not sent once it is this close to the cache lapsing.
const GIVE_UP_BEFORE = 2 * MINUTE;
// The fewest minutes before the cache lapses one may pick: it is not sent at all closer than `GIVE_UP_BEFORE`.
const LEAST_BEFORE = 3;
// The minutes the menu offers as they are; Shift asks for others.
const USUAL_BEFORE = 10;
// What the dialog for a number of minutes from now starts with while the quota's reset is not known.
const USUAL_AFTER = 50;
const TICK_MS = 5_000;
// Besides each new event of the session, its cache is worked out again this often.
const RECOUNT_MS = MINUTE;
const STORE_KEY = 'ccdt.custom.delayedSends';
// A message set for a time is tried this long after it, as a scheduled task's run is.
const AT_GRACE = 10 * MINUTE;
// How many minutes from now one may be set for.
const MOST_MINUTES = 24 * 60;
// A repeating message is left alone this long after it was sent.
const REST = MINUTE;
// The least context of the service's idle compaction, until the service says what it is set to.
const USUAL_LEAST_TOKENS = 100_000;

// How large a session's context is, of how large a window.
export type ContextSize = { tokens: number; window: number };

export type DelayedSend = {
  sessionId: string;
  text: string;
  // Minutes before the cache lapses.
  before: number;
  // When the cache lapses, as the session's last turn that wrote one says.
  expiresAt: number;
  // How long that cache lasts, in milliseconds: a later turn is taken to write one as long.
  ttl: number;
  // Set for a time instead (`at`): a minute after the five-hour quota is reset, or `after` minutes from when it was set.
  mode?: 'reset' | 'after';
  at?: number;
  after?: number;
  // Sent before every lapse of the cache, not once; after a send nothing is done with it until `restUntil`.
  repeat?: boolean;
  restUntil?: number;
  // How many times a repeating message has gone since it was set.
  sentCount?: number;
  // The session's context as last read; missing when it is not known, which holds nothing back.
  context?: ContextSize;
  // Held back, as the context became too small.
  held?: boolean;
};
// What the user picks in the menu.
export type DelayedChoice =
  | { mode: 'cache'; before: number; repeat?: boolean }
  | { mode: 'reset'; at: number }
  | { mode: 'after'; after: number };
export const sendAt = (item: DelayedSend) =>
  item.mode ? item.at! : Math.max(item.expiresAt - item.before * MINUTE, item.restUntil ?? 0);
export const giveUpAt = (item: DelayedSend) =>
  item.mode ? item.at! + AT_GRACE : item.expiresAt - GIVE_UP_BEFORE;

// When the prompt cache of the session lapses and how long it lasts, or null; from the events this window already
// holds, no more is asked of the service. Every model request reads the cache and writes it again, so it lasts from
// the start of the session's latest request: one goes out as soon as the user's message or a tool result is there, and
// it is known to have gone once the model answers it. That is during a turn too, not only once it ends. How long it
// lasts is what the latest turn's figures (`native.metrics`) said. A turn going on is taken to write one as long; when
// no figures of a finished turn are among the events held (a long turn going on fills the page the window was given),
// an hour, as Claude Code writes on a subscription.
const DEFAULT_TTL = 60 * MINUTE;
const REQUESTS = new Set<SessionEvent['payload']['type']>(['message.user', 'tool.result']);
const ANSWERS = new Set<SessionEvent['payload']['type']>([
  'text.delta',
  'thinking.delta',
  'tool.requested',
  'tool.input',
  'native.metrics',
]);
export function cacheExpiry(events: SessionEvent[]): { at: number; ttl: number } | null {
  let ttl = 0;
  let ended = 0;
  for (let index = events.length - 1; index >= 0 && !ttl; index--) {
    const { payload, createdAt } = events[index];
    if (payload.type === 'native.metrics' && payload.cacheTtl) {
      ttl = (payload.cacheTtl === '1h' ? 60 : 5) * MINUTE;
      ended = Date.parse(createdAt);
    }
  }
  let answered = false;
  for (let index = events.length - 1; index >= 0; index--) {
    const { type } = events[index].payload;
    if (ANSWERS.has(type)) answered = true;
    else if (answered && REQUESTS.has(type)) {
      const lasts = ttl || DEFAULT_TTL;
      return { at: Date.parse(events[index].createdAt) + lasts, ttl: lasts };
    }
  }
  // The request is not among the events held: the turn's end is as near as they tell.
  return ttl ? { at: ended + ttl, ttl } : null;
}

// The session's context as its events last read it (small again after a compaction); null when they do not tell.
export function contextSize(events: SessionEvent[]): ContextSize | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const { payload } = events[index];
    if (payload.type === 'native.metrics' && payload.context)
      return { tokens: payload.context.usedTokens, window: payload.context.windowTokens };
  }
  return null;
}

// Why a context is too small for a message to go before its cache lapses, in words; null when it is large enough or
// not known. The share asked for is worked out from the setting and the session's own window. `held` words it for a
// message already set.
export function contextTooSmall(
  t: T,
  context: ContextSize | null | undefined,
  settings: IdleCompaction | null,
  held = false,
) {
  const least = settings?.minTokens ?? USUAL_LEAST_TOKENS;
  if (!context || context.tokens >= least) return null;
  // The share used is rounded down, so that it never reads as the share asked for.
  const share = (tokens: number, round: (value: number) => number) =>
    round((tokens / context.window) * 1000) / 10;
  return t(held ? 'custom:delayed.contextHeld' : 'custom:delayed.contextLow', {
    least: share(least, Math.round),
    used: share(context.tokens, Math.floor),
  });
}

// Counts up once a minute: what is worked out from it is worked out again then, events or not.
export function useMinute() {
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute((count) => count + 1), RECOUNT_MS);
    return () => clearInterval(timer);
  }, []);
  return minute;
}

// When the five-hour quota is reset, as the account's quota last said; null when it says nothing.
export function hourResetAt(quota: AccountQuota | null | undefined) {
  const at = quota?.rateLimits?.windows.find((window) => window.name === 'five_hour')?.resetsAt;
  const time = at ? Date.parse(at) : NaN;
  return Number.isNaN(time) ? null : time;
}

// What the notice says of a message that was not sent.
export function gaveUpNotice(t: T, item: DelayedSend, title: string, error?: string) {
  if (error) return t('custom:delayed.notSentError', { title, error });
  if (item.mode)
    return t('custom:delayed.notSentLate', { title, giveUp: clock(t, giveUpAt(item)) });
  return t('custom:delayed.notSentBody', { title });
}

// A session works on a turn while a chat run holds it or its terminal works or waits.
const working = (session: Session) =>
  !!session.activeRun &&
  (session.activeRun.surface !== 'terminal' ||
    session.activeRun.activity === 'working' ||
    session.activeRun.activity === 'waiting');

const clock = (t: T, at: number) =>
  new Date(at).toLocaleTimeString(localeOf(t), { hour: '2-digit', minute: '2-digit' });

function load(): Record<string, DelayedSend> {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Record<
      string,
      DelayedSend
    >;
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}

export function useDelayedSends({
  attempt,
  gaveUp,
  paused,
  expiry,
  context,
  tooSmall,
  sessions,
}: {
  // Sends the message; false when the session cannot take it yet. A thrown error ends it, as `gaveUp` with the error.
  attempt: (item: DelayedSend) => Promise<boolean>;
  gaveUp: (item: DelayedSend, error?: string) => void;
  // The message is held back from now on, for what `tooSmall` said.
  paused: (item: DelayedSend, small: string) => void;
  // The cache of the session being read, as its events now say: a later turn moves its message on with it.
  expiry: { sessionId: string; at: number } | null;
  // The context of the session being read, kept with its message for when another session is read.
  context: ({ sessionId: string } & ContextSize) | null;
  // Why the context is too small for a message to go before the cache lapses; null when it is not, undefined while the
  // service has not said what it asks for, when nothing is held back or let go on.
  tooSmall: (context: ContextSize | undefined) => string | null | undefined;
  // Every session as the window knows it: a turn of one ending moves its message on.
  sessions: readonly Session[];
}) {
  const [items, setItems] = useState<Record<string, DelayedSend>>(load);
  const latest = useRef(items);
  const handlers = useRef({ attempt, gaveUp, paused, tooSmall });
  handlers.current = { attempt, gaveUp, paused, tooSmall };
  const trying = useRef(new Set<string>());
  const change = (update: (items: Record<string, DelayedSend>) => Record<string, DelayedSend>) => {
    const next = update(latest.current);
    latest.current = next;
    localStorage.setItem(STORE_KEY, JSON.stringify(next));
    setItems(next);
  };
  const remove = (sessionId: string) => {
    const item = latest.current[sessionId];
    if (item) change(({ [sessionId]: _gone, ...rest }) => rest);
    return item;
  };
  // The cache lapses later than the message was set for: it goes later too.
  const extend = (sessionId: string, at: number) => {
    const item = latest.current[sessionId];
    if (item && !item.mode && at > item.expiresAt)
      change((all) => ({ ...all, [sessionId]: { ...item, expiresAt: at } }));
  };
  // Sent: gone, or, when it repeats, set for the cache this send writes. One cancelled meanwhile stays gone.
  const sent = (sessionId: string) => {
    const item = latest.current[sessionId];
    if (!item?.repeat) return void remove(sessionId);
    const now = Date.now();
    change((all) => ({
      ...all,
      [sessionId]: {
        ...item,
        expiresAt: now + item.ttl,
        restUntil: now + REST,
        sentCount: (item.sentCount ?? 0) + 1,
      },
    }));
  };
  const known = useRef(sessions);
  known.current = sessions;
  const minute = useMinute();
  useEffect(() => {
    if (expiry) extend(expiry.sessionId, expiry.at);
  }, [expiry?.sessionId, expiry?.at, minute]);
  useEffect(() => {
    const item = context && latest.current[context.sessionId];
    if (!item || item.mode) return;
    const { sessionId, tokens, window } = context;
    if (item.context?.tokens !== tokens || item.context.window !== window)
      change((all) => ({ ...all, [sessionId]: { ...item, context: { tokens, window } } }));
  }, [context?.sessionId, context?.tokens, context?.window]);
  const busy = useRef(new Map<string, boolean>());
  useEffect(() => {
    for (const session of sessions) {
      const now = working(session);
      const before = busy.current.get(session.id);
      busy.current.set(session.id, now);
      const item = latest.current[session.id];
      // A turn that went to the session's own delayed message ends with it gone, so this is another turn; or it repeats,
      // and its next time counts from this turn's end too.
      if (before && !now && item) extend(session.id, Date.now() + item.ttl);
    }
  }, [sessions]);
  useEffect(() => {
    const tick = async () => {
      const now = Date.now();
      for (const sessionId of Object.keys(latest.current)) {
        const item = latest.current[sessionId];
        if (!item || trying.current.has(sessionId)) continue;
        const session = known.current.find((one) => one.id === sessionId);
        const inTurn = !!session && working(session);
        // During a turn the reading is the one before it: it is asked once the turn is over.
        const small = item.mode || inTurn ? undefined : handlers.current.tooSmall(item.context);
        if (small) {
          if (!item.held) {
            change((all) => ({ ...all, [sessionId]: { ...item, held: true } }));
            handlers.current.paused(item, small);
          }
          continue;
        }
        if (item.held) {
          // It goes on with a cache that can still be read; until a turn writes one it stays held. The change runs this
          // again, which sends it if it is due.
          if (small === null && now < giveUpAt(item))
            change((all) => ({ ...all, [sessionId]: { ...item, held: undefined } }));
          continue;
        }
        if (now < sendAt(item)) continue;
        if (now >= giveUpAt(item)) {
          // A turn going on keeps writing the cache, and its end moves a repeating message on.
          if (item.repeat && inTurn) continue;
          remove(item.sessionId);
          handlers.current.gaveUp(item);
          continue;
        }
        trying.current.add(item.sessionId);
        try {
          if (await handlers.current.attempt(item)) sent(item.sessionId);
        } catch (error) {
          remove(item.sessionId);
          handlers.current.gaveUp(item, error instanceof Error ? error.message : String(error));
        } finally {
          trying.current.delete(item.sessionId);
        }
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), TICK_MS);
    return () => clearInterval(timer);
  }, [items]);
  return {
    items,
    schedule: (item: DelayedSend) => change((all) => ({ ...all, [item.sessionId]: item })),
    // Takes the message back, to be put into the message box or sent at once.
    cancel: remove,
  };
}

// The button beside the send button: picks when the draft is sent, before every lapse of the cache, before the next one
// only, or a minute after the five-hour quota is reset. Held Shift, the first two ask how many minutes before, the last
// how many minutes from now, starting with those until that minute after the reset. With no reset known, the last
// always asks.
export function DelayedSendButton({
  drafts,
  sessionId,
  expiresAt,
  tooSmall,
  resetAt,
  pending,
  disabled,
  choose,
}: {
  // The button follows the draft by itself, so typing does not redraw the whole app.
  drafts: DraftStore;
  sessionId: string;
  expiresAt: number | null;
  // Why the context is too small to send before the cache lapses; null when it is not.
  tooSmall: string | null;
  // When the five-hour quota is reset, as the account's quota last said; null when it says nothing.
  resetAt: number | null;
  pending: boolean;
  disabled: boolean;
  choose: (choice: DelayedChoice) => void;
}) {
  const t = useT();
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(sessionId));
  const [menu, setMenu] = useState<MenuPosition | null>(null);
  const [asking, setAsking] = useState<'repeat' | 'cache' | 'after' | null>(null);
  // Whether Shift was held as an item was picked: the menu does not hand its items the event.
  const shift = useRef(false);
  useEffect(() => {
    if (!menu) return;
    const note = (event: PointerEvent | KeyboardEvent) => {
      shift.current = event.shiftKey;
    };
    document.addEventListener('pointerdown', note, true);
    document.addEventListener('keydown', note, true);
    return () => {
      document.removeEventListener('pointerdown', note, true);
      document.removeEventListener('keydown', note, true);
    };
  }, [menu]);
  const now = Date.now();
  // The most minutes before the cache lapses one may pick: the time to send is still to come.
  const most = expiresAt ? Math.ceil((expiresAt - now) / MINUTE) - 1 : 0;
  const noCache = !expiresAt
    ? t('custom:delayed.noCache')
    : expiresAt <= now
      ? t('custom:delayed.expired')
      : most < LEAST_BEFORE
        ? t('custom:delayed.tooLate')
        : tooSmall;
  const reason = pending
    ? t('custom:delayed.pending')
    : !draft.trim()
      ? t('custom:delayed.noDraft')
      : null;
  const reset = resetAt && resetAt > now ? resetAt + MINUTE : null;
  const before = Math.min(USUAL_BEFORE, most);
  const pick = (what: 'repeat' | 'cache' | 'after') => {
    setMenu(null);
    if (shift.current) setAsking(what);
    else if (what !== 'after') choose({ mode: 'cache', before, repeat: what === 'repeat' });
    else if (reset) choose({ mode: 'reset', at: reset });
    else setAsking('after');
  };
  return (
    <>
      <IconButton
        title={reason ?? t('custom:delayed.button')}
        className="delayed-send-button"
        disabled={disabled || !!reason}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setMenu({ x: box.left, y: box.top - 6, above: true });
        }}
      >
        <Clock />
      </IconButton>
      {menu && (
        <Menu
          {...menu}
          label={t('custom:delayed.menuLabel')}
          items={[
            {
              id: 'repeat',
              label: noCache
                ? t('custom:delayed.repeatPlain', { minutes: USUAL_BEFORE })
                : t('custom:delayed.repeatOption', {
                    minutes: before,
                    time: clock(t, expiresAt! - before * MINUTE),
                  }),
              detail: noCache ?? t('custom:delayed.repeatDetail'),
              hint: noCache ? undefined : t('custom:delayed.shiftHint'),
              disabled: !!noCache,
              run: () => pick('repeat'),
            },
            {
              id: 'cache',
              label: noCache
                ? t('custom:delayed.cachePlain', { minutes: USUAL_BEFORE })
                : t('custom:delayed.cacheOption', {
                    minutes: before,
                    time: clock(t, expiresAt! - before * MINUTE),
                  }),
              detail: noCache ?? t('custom:delayed.heading', { expires: clock(t, expiresAt!) }),
              hint: noCache ? undefined : t('custom:delayed.shiftHint'),
              disabled: !!noCache,
              run: () => pick('cache'),
            },
            {
              id: 'reset',
              label: reset
                ? t('custom:delayed.resetOption', { time: clock(t, reset) })
                : t('custom:delayed.resetPlain'),
              detail: reset ? undefined : t('custom:delayed.resetUnknown'),
              hint: reset ? t('custom:delayed.shiftAfter') : undefined,
              run: () => pick('after'),
            },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      {(asking === 'cache' || asking === 'repeat') && expiresAt && (
        <MinutesDialog
          title={t(
            asking === 'repeat' ? 'custom:delayed.repeatTitle' : 'custom:delayed.cacheTitle',
          )}
          label={t('custom:delayed.minutesLabel', { least: LEAST_BEFORE, most })}
          least={LEAST_BEFORE}
          most={most}
          start={before}
          at={(minutes) =>
            t('custom:delayed.cacheAt', {
              time: clock(t, expiresAt - minutes * MINUTE),
              expires: clock(t, expiresAt),
            })
          }
          close={() => setAsking(null)}
          choose={(before) => {
            setAsking(null);
            choose({ mode: 'cache', before, repeat: asking === 'repeat' });
          }}
        />
      )}
      {asking === 'after' && (
        <MinutesDialog
          title={t('custom:delayed.afterTitle')}
          label={t('custom:delayed.minutesLabel', { least: 1, most: MOST_MINUTES })}
          least={1}
          most={MOST_MINUTES}
          start={reset ? Math.ceil((reset - now) / MINUTE) : USUAL_AFTER}
          at={(minutes) =>
            t('custom:delayed.afterAt', { time: clock(t, Date.now() + minutes * MINUTE) })
          }
          close={() => setAsking(null)}
          choose={(after) => {
            setAsking(null);
            choose({ mode: 'after', after });
          }}
        />
      )}
    </>
  );
}

// Asks for a whole number of minutes between `least` and `most`, and says when that sends the draft.
function MinutesDialog({
  title,
  label,
  least,
  most,
  start,
  at,
  close,
  choose,
}: {
  title: string;
  label: string;
  least: number;
  most: number;
  start: number;
  at: (minutes: number) => string;
  close: () => void;
  choose: (minutes: number) => void;
}) {
  const t = useT();
  const [value, setValue] = useState(String(start));
  const minutes = Number(value);
  const valid = Number.isInteger(minutes) && minutes >= least && minutes <= most;
  return (
    <Modal title={title} onClose={close}>
      {/* Not a form: the dialog is drawn inside the message box's form, which a submit here would reach. */}
      <div className="dialog-form">
        <label>
          {label}
          <input
            type="number"
            min={least}
            max={most}
            step={1}
            value={value}
            autoFocus
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (valid) choose(minutes);
            }}
          />
        </label>
        {valid && <p className="muted">{at(minutes)}</p>}
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={close}>
            {t('common:cancel')}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!valid}
            onClick={() => choose(minutes)}
          >
            {t('custom:delayed.afterConfirm')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// Above the message box of the session being read while a message of it waits.
export function DelayedSendBar({
  item,
  small,
  sendNow,
  cancel,
}: {
  item: DelayedSend;
  // Why its context is too small, for one held back; null when it is large enough again and waits for a cache.
  small: string | null;
  sendNow: () => void;
  cancel: () => void;
}) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const due = !item.held && now >= sendAt(item);
  return (
    <div className="elsewhere-bar delayed-send-bar" role="status">
      <Clock />
      <p>
        {item.held
          ? (small ?? t('custom:delayed.heldCache'))
          : due
            ? t('custom:delayed.waiting', { giveUp: clock(t, giveUpAt(item)) })
            : item.mode === 'reset'
              ? t('custom:delayed.scheduledReset', {
                  time: clock(t, sendAt(item)),
                  giveUp: clock(t, giveUpAt(item)),
                })
              : item.mode === 'after'
                ? t('custom:delayed.scheduledAfter', {
                    time: clock(t, sendAt(item)),
                    minutes: item.after ?? 0,
                    giveUp: clock(t, giveUpAt(item)),
                  })
                : t(item.repeat ? 'custom:delayed.scheduledRepeat' : 'custom:delayed.scheduled', {
                    time: clock(t, sendAt(item)),
                    expires: clock(t, item.expiresAt),
                    minutes: item.before,
                    giveUp: clock(t, giveUpAt(item)),
                  })}
        {item.repeat && (
          <>
            <br />
            <small>{t('custom:delayed.repeatCount', { count: item.sentCount ?? 0 })}</small>
          </>
        )}
        {!due && !item.held && !item.mode && (
          <>
            <br />
            <small>{t('custom:delayed.follows')}</small>
          </>
        )}
        <br />
        <small title={item.text}>
          {item.text.length > 120 ? `${item.text.slice(0, 120)}…` : item.text}
        </small>
      </p>
      {!item.repeat && (
        <button type="button" className="button primary" onClick={sendNow}>
          {t('custom:delayed.sendNow')}
        </button>
      )}
      <button type="button" className="button secondary" onClick={cancel}>
        {t(item.repeat ? 'custom:delayed.stopRepeat' : 'custom:delayed.cancel')}
      </button>
    </div>
  );
}
