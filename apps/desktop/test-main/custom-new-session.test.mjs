// [custom] The model and effort a new session starts with (src/CustomNewSession.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newSessionModel, setUpNewSession } from '../src/CustomNewSession.ts';

const row = (value, resolvedModel) => ({ value, resolvedModel });

test('Opus 5.6 is chosen by its entry in the list, never by the account default', () => {
  const list = [row('default', 'claude-opus-5-6'), row('opus', 'claude-opus-5-6')];
  assert.equal(newSessionModel(list), 'opus');
  // Once "opus" is a later model, the entry of 5.6 itself.
  assert.equal(
    newSessionModel([row('opus', 'claude-opus-6'), row('claude-opus-5-6', 'claude-opus-5-6')]),
    'claude-opus-5-6',
  );
  assert.equal(newSessionModel([row('default', 'claude-opus-5-6')]), 'claude-opus-5-6');
  assert.equal(newSessionModel(undefined), 'claude-opus-5-6');
});

test('a new session is set up once made; a refusal is told and does not undo it', async () => {
  const sent = [];
  const client = {
    state: { sessions: [{ id: 's1', permissionMode: 'plan' }], capabilities: null },
    request: async (command) => void sent.push(command),
  };
  const failures = [];
  await setUpNewSession(client, 's1', (error) => failures.push(error.message));
  assert.deepEqual(sent, [
    {
      type: 'session.configure',
      sessionId: 's1',
      permissionMode: 'plan',
      model: 'claude-opus-5-6',
      effort: 'medium',
    },
  ]);
  client.request = async () => {
    throw new Error('no');
  };
  await setUpNewSession(client, 's1', (error) => failures.push(error.message));
  assert.deepEqual(failures, ['no']);
});
