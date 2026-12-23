// [custom] The names of the default model and effort (src/CustomDefaultModel.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultEffort,
  defaultLabel,
  defaultModelName,
  lastModelName,
  shortLabel,
} from '../src/CustomDefaultModel.ts';

const row = {
  value: 'default',
  resolvedModel: 'claude-opus-5-6',
  displayName: 'Default (recommended)',
  description: 'Opus 5.6 · For complex work and everyday tasks',
};

test('the default model is named by its own row, its description or its id', () => {
  const opus = { ...row, value: 'opus', displayName: 'Opus', description: 'Opus 5.6 · Best' };
  assert.equal(defaultModelName([row, opus]), 'Opus 5.6');
  assert.equal(defaultModelName([row]), 'Opus 5.6');
  assert.equal(defaultModelName([{ ...row, description: 'Best' }]), 'claude-opus-5-6');
  assert.equal(defaultModelName([opus]), undefined);
  assert.equal(defaultModelName(undefined), undefined);
});

test('the model is that of the last run, the default of the list before it', () => {
  const sonnet = { ...row, value: 'sonnet', resolvedModel: 'claude-sonnet-5-6' };
  const models = [row, { ...sonnet, displayName: 'Sonnet', description: 'Sonnet 5.6 · Fast' }];
  assert.equal(lastModelName(models, null), 'Opus 5.6');
  assert.equal(lastModelName(models, { model: 'claude-opus-5-6' }), 'Opus 5.6');
  assert.equal(lastModelName(models, { model: 'claude-sonnet-5-6' }), 'Sonnet 5.6');
  assert.equal(lastModelName(models, { model: 'claude-other' }), 'claude-other');
  assert.equal(lastModelName(undefined, { model: 'claude-other' }), 'claude-other');
});

test('the label holds what is known', () => {
  const name = row.displayName;
  assert.equal(defaultLabel(name, 'Opus 5.6', '中', false), 'Default[Opus 5.6](recommended[中])');
  assert.equal(defaultLabel(name, 'Opus 5.6', undefined, false), 'Default[Opus 5.6](recommended)');
  assert.equal(defaultLabel(name, 'Opus 5.6', undefined, true), 'Default[Opus 5.6]');
  assert.equal(defaultLabel('Default', 'Opus 5.6', '中', false), 'Default[Opus 5.6](中)');
  assert.equal(defaultLabel('Default', undefined, undefined, false), 'Default');
});

test('the short form keeps the model and the effort', () => {
  assert.equal(shortLabel('Default[Opus 5.6](recommended[中])'), 'Def[Opus 5.6](rec[中])');
  assert.equal(shortLabel('Default[Opus 5.6]'), 'Def[Opus 5.6]');
});

test('the effort is that of a run left at the defaults', () => {
  const ran = { model: 'claude-opus-5-6', effort: 'high', requestedEffort: null };
  assert.equal(defaultEffort(row, ran), 'high');
  assert.equal(defaultEffort(row, { ...ran, requestedEffort: 'high' }), undefined);
  assert.equal(defaultEffort(row, { ...ran, model: 'claude-sonnet-5-6' }), 'high');
  assert.equal(defaultEffort(row, { ...ran, effort: null }), undefined);
  assert.equal(defaultEffort(row, null), undefined);
  assert.equal(defaultEffort({ ...row, value: 'opus' }, ran), undefined);
});
