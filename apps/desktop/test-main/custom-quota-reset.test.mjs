// [custom] The 5-hour reset time by the message box (src/CustomQuotaReset.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { hourResetSuffix } from '../src/CustomQuotaReset.ts';

test('the 5-hour figure gets its reset as local time, the others nothing', () => {
  const at = new Date(2026, 11, 16, 15, 5);
  assert.equal(
    hourResetSuffix({ label: '5 小时', resetsAt: at.toISOString() }, '5 小时'),
    ' T15:05',
  );
  assert.equal(hourResetSuffix({ label: '每周', resetsAt: at.toISOString() }, '5 小时'), '');
  assert.equal(hourResetSuffix({ label: '5 小时', resetsAt: null }, '5 小时'), '');
  assert.equal(hourResetSuffix({ label: '5 小时', resetsAt: 'not a time' }, '5 小时'), '');
});
