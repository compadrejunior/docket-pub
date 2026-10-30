import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReadiness } from './item-readiness.mjs';

const FENCE = '```';
const story = (criteria) => ['---', 'id: US-001', '---', '', '# Title', '', '## Acceptance Criteria', '', ...criteria, '', '## Non-Functional Requirements', '', 'None.', ''].join('\n');
const crit = (title, ticked = false) => [`- [${ticked ? 'x' : ' '}] ${title}`, '', `  ${FENCE}gherkin`, `  Scenario: ${title}`, '    Given a', '    When b', '    Then c', `  ${FENCE}`, ''];

test('well-formed criteria pass, ticked or not', () => {
  const r = checkReadiness(story([...crit('one'), ...crit('two')]));
  assert.deepEqual(r.errors, []);
  assert.deepEqual([r.criteria, r.scenarios, r.ticked], [2, 2, 0]);
});

test('a criterion with no scenario is reported with both counts', () => {
  const r = checkReadiness(story([...crit('one'), '- [ ] two, with no scenario']));
  assert.match(r.errors[0], /2 criteria but 1 Gherkin scenario/);
});

test('a scenario without a criterion is also a mismatch', () => {
  const r = checkReadiness(story([...crit('one'), `${FENCE}gherkin`, 'Scenario: orphan', FENCE]));
  assert.match(r.errors[0], /1 criteria but 2 Gherkin/);
});

test('placeholders and a missing section are errors', () => {
  assert.match(checkReadiness(story([...crit('one'), 'This part needs deeper analysis.'])).errors.join(), /placeholder/);
  assert.match(checkReadiness('# no section here').errors[0], /no "## Acceptance Criteria" section/);
  assert.match(checkReadiness(story(['Just prose.'])).errors.join(), /no checkbox criteria/);
});

test('--complete requires every box to be ticked', () => {
  const partial = story([...crit('one', true), ...crit('two', false)]);
  assert.deepEqual(checkReadiness(partial).errors, []);
  assert.match(checkReadiness(partial, { complete: true }).errors[0], /1 of 2 criteria are not ticked/);
  assert.deepEqual(checkReadiness(story([...crit('one', true)]), { complete: true }).errors, []);
});

test('a Scenario line outside a fence is not counted, and a fenced checkbox is not a criterion', () => {
  const r = checkReadiness(story([...crit('one'), 'Scenario: stray prose line', `${FENCE}`, '- [ ] inside a code block', FENCE]));
  assert.equal(r.criteria, 1);
  assert.equal(r.scenarios, 1);
});
