// [custom] Opening a session's ccdt terminal on this computer, asked for from a phone (the WeChat mini program). A
// browser login has no way to this computer but what the service passes on, and the service passes on a window's
// reading of a background service's log to the client that holds the computer's commands, whatever the name. So the
// phone reads the log of `ccdt-<the session's ID without its dashes>`; the service needs to know nothing of it:
//   tail 1   open the terminal, or wait on for the one being opened
//   tail 2   only wait on
// The "log" is JSON: { status: 'opening' }, for the phone to ask again, or how it went, as for another computer
// (custom-remote-ccdt.cjs). The window opens it, for a session it knows itself, signed in with its own token.
const { randomUUID } = require('node:crypto');

const serviceName = /^ccdt-([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/;
const WAITS = {
  // How long the window has to take the request, and then to answer, as in custom-remote-ccdt.cjs.
  take: 10_000,
  answer: 150_000,
  // The service gives a computer 20 seconds to answer.
  reply: 12_000,
  // How long the outcome is kept for a phone that lost its connection meanwhile.
  keep: 60_000,
};

// `ask` tells the window of a request: { id, sessionId }.
function createPhoneCcdt(ask, waits = WAITS) {
  // By session, what is being opened or was a moment ago; by request ID, those not answered yet.
  const jobs = new Map();
  const asked = new Map();
  function open(sessionId) {
    const id = randomUUID();
    const job = { done: undefined, result: undefined };
    jobs.set(sessionId, job);
    job.done = new Promise((resolve) => {
      const request = {
        taken: false,
        finish(result) {
          clearTimeout(request.timer);
          asked.delete(id);
          job.result = result;
          setTimeout(() => {
            if (jobs.get(sessionId) === job) jobs.delete(sessionId);
          }, waits.keep).unref();
          resolve();
        },
      };
      request.expire = (status, ms) => {
        clearTimeout(request.timer);
        request.timer = setTimeout(() => request.finish({ status }), ms);
        request.timer.unref();
      };
      asked.set(id, request);
      // No window here has the session, or none is connected.
      request.expire('unanswered', waits.take);
      ask({ id, sessionId });
    });
    return job;
  }
  async function reply(sessionId, starting) {
    let job = jobs.get(sessionId);
    if (starting && (!job || job.result)) job = open(sessionId);
    if (!job) return { status: 'unanswered' };
    let timer;
    await Promise.race([
      job.done,
      new Promise((resolve) => {
        timer = setTimeout(resolve, waits.reply);
      }),
    ]);
    clearTimeout(timer);
    return job.result ?? { status: 'opening' };
  }
  return {
    // Answers the phone's requests in the manager's place; every other goes to the manager.
    attach(manager) {
      const handle = manager.handleRequest.bind(manager);
      manager.handleRequest = async (request) => {
        const session = request.action === 'log' && serviceName.exec(request.name);
        if (!session) return handle(request);
        const log = JSON.stringify(await reply(session.slice(1).join('-'), request.tail === 1));
        return { ok: true, log, truncated: false };
      };
      return manager;
    },
    // Of the window's `take` and `answer`: undefined for a request that is not a phone's.
    take(id) {
      const request = asked.get(id);
      if (!request) return undefined;
      if (request.taken) return false;
      request.taken = true;
      request.expire('unfinished', waits.answer);
      return true;
    },
    answer(id, result) {
      const request = asked.get(id);
      if (!request) return false;
      request.finish(result);
      return true;
    },
  };
}

module.exports = { createPhoneCcdt };
