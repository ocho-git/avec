import assert from 'node:assert/strict';
import { test } from 'node:test';
import { menuStep } from '../src/model/menu-keys.ts';
import { accountLabel, personLine } from '../src/model/person-line.ts';

test('menu keys: down and up step and wrap, Home and End go to the ends, other keys are left alone', () => {
  assert.equal(menuStep('ArrowDown', 0, 3), 1);
  assert.equal(menuStep('ArrowDown', 2, 3), 0);
  assert.equal(menuStep('ArrowUp', 0, 3), 2);
  assert.equal(menuStep('ArrowDown', -1, 3), 0, 'from the button, the first item');
  assert.equal(menuStep('ArrowUp', -1, 3), 2);
  assert.equal(menuStep('Home', 2, 3), 0);
  assert.equal(menuStep('End', 0, 3), 2);
  assert.equal(menuStep('Tab', 0, 3), null, 'Tab keeps the page’s own order');
  assert.equal(menuStep('ArrowDown', 0, 0), null);
});

test('a person’s second line: username and email where known, nothing invented', () => {
  assert.deepEqual(personLine({ username: 'anna', email: 'anna@example.com' }), { username: '@anna', email: 'anna@example.com' });
  assert.deepEqual(personLine({ email: 'anna@example.com' }), { email: 'anna@example.com' });
  assert.deepEqual(personLine({ username: null, email: null }), {}, 'no placeholder when neither is known');
});

test('the account button names the person, and their email when known', () => {
  assert.equal(accountLabel('Anna', 'anna@example.com'), 'Account: Anna, anna@example.com');
  assert.equal(accountLabel('Anna'), 'Account: Anna');
});
