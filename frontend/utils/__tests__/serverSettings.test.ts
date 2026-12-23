import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSetting,
  serializeSettingValue,
  stableOptions,
  groupSettings,
  type Setting,
  type SettingOption,
} from '../serverSettings.ts';

const baseSetting = (overrides: Partial<Setting>): Setting => ({
  key: 'test',
  group: 'general',
  type: 'string',
  label: 'Test',
  value: '',
  ...overrides,
});

describe('validateSetting', () => {
  it('allows booleans and empty strings', () => {
    assert.equal(validateSetting(baseSetting({ type: 'boolean' }), true), null);
    assert.equal(validateSetting(baseSetting({ type: 'integer', min: 1 }), ''), null);
  });

  it('validates integers and floats with min/max', () => {
    const intSetting = baseSetting({ type: 'integer', min: 1, max: 10 });
    assert.equal(validateSetting(intSetting, 'abc'), 'Enter a valid number.');
    assert.equal(validateSetting(intSetting, '3.5'), 'Enter a whole number.');
    assert.equal(validateSetting(intSetting, '0'), 'Minimum is 1.');
    assert.equal(validateSetting(intSetting, '11'), 'Maximum is 10.');
    assert.equal(validateSetting(intSetting, '5'), null);

    const floatSetting = baseSetting({ type: 'float', min: 0.5, max: 2.5 });
    assert.equal(validateSetting(floatSetting, '1.5'), null);
    assert.equal(validateSetting(floatSetting, '0.1'), 'Minimum is 0.5.');
  });

  it('validates string lengths and regex pattern (ignoring invalid regex)', () => {
    const s = baseSetting({
      type: 'string',
      minLength: 2,
      maxLength: 5,
      pattern: '^[a-z]+$',
      patternMessage: 'Letters only.',
    });
    assert.equal(validateSetting(s, 'a'), 'At least 2 characters.');
    assert.equal(validateSetting(s, 'abcdef'), 'At most 5 characters.');
    assert.equal(validateSetting(s, 'ab1'), 'Letters only.');
    assert.equal(validateSetting(s, 'abc'), null);

    const badRegex = baseSetting({ type: 'string', pattern: '[invalid' });
    assert.equal(validateSetting(badRegex, 'abc'), null);
  });
});

describe('serializeSettingValue', () => {
  it('converts values according to setting type', () => {
    assert.equal(serializeSettingValue(baseSetting({ type: 'boolean' }), true), true);
    assert.equal(serializeSettingValue(baseSetting({ type: 'string', nullable: true }), ''), null);
    assert.equal(serializeSettingValue(baseSetting({ type: 'integer' }), '42'), 42);
    assert.equal(serializeSettingValue(baseSetting({ type: 'integer' }), 'oops'), 'oops');
    assert.equal(serializeSettingValue(baseSetting({ type: 'float' }), '3.14'), 3.14);
    assert.equal(serializeSettingValue(baseSetting({ type: 'string' }), 'hello'), 'hello');
  });

  it('preserves numeric option types for select settings', () => {
    const select = baseSetting({
      type: 'select',
      options: [
        { value: 1, label: 'One' },
        { value: 'two', label: 'Two' },
      ],
    });
    assert.equal(serializeSettingValue(select, '1'), 1);
    assert.equal(serializeSettingValue(select, 'two'), 'two');
    assert.equal(serializeSettingValue(select, 'freeform'), 'freeform');
  });
});

describe('stableOptions', () => {
  it('filters out unstable options except the currently kept value', () => {
    const opts: SettingOption[] = [
      { value: '1.21', label: '1.21', stable: true },
      { value: '1.21-rc1', label: '1.21 RC1', stable: false },
      { value: '1.21-pre1', label: '1.21 Pre1', stable: false },
      { value: 'legacy', label: 'Legacy' },
    ];
    assert.deepEqual(
      stableOptions(opts, '1.21-rc1').map((o) => o.value),
      ['1.21', '1.21-rc1', 'legacy']
    );
  });
});

describe('groupSettings', () => {
  it('groups settings and sorts by group order with fallback order 999', () => {
    const settings = [
      baseSetting({ key: 'a', group: 'unknown' }),
      baseSetting({ key: 'b', group: 'network' }),
      baseSetting({ key: 'c', group: 'general' }),
      baseSetting({ key: 'd', group: 'general' }),
    ];
    const grouped = groupSettings(settings, [
      { id: 'general', label: 'General', order: 1 },
      { id: 'network', label: 'Network', order: 2 },
    ]);
    assert.deepEqual(
      grouped.map((g) => [g.group.id, g.settings.map((s) => s.key)]),
      [
        ['general', ['c', 'd']],
        ['network', ['b']],
        ['unknown', ['a']],
      ]
    );
  });
});
