// Run with Node 24. Simulate the key changes reported by the page frame.
import assert from 'node:assert/strict';
import { PeekHistory } from '../../entrypoints/content/peek-history.ts';

const history = new PeekHistory();
const a = 'https://a.test/';
const b = 'https://b.test/';
const update = (url, key, rest) => history.update({ url, history: { key, ...rest } });

assert.equal(update(a, 'first'), true, 'a new entry, which other peeks must not traverse across');
assert.equal(update(a, 'first'), false); // pageshow or reload
assert(!history.canGo('back'));
update(a, 'second', { back: 'first' }); // pushState to the same URL
assert.deepEqual(history.go('back'), { type: 'traverse', key: 'first' });
update(a, 'first', { forward: 'second' });
assert.deepEqual(history.go('forward'), { type: 'traverse', key: 'second' });
update(a, 'second', { back: 'first' });
update(b, 'other');
assert.deepEqual(history.go('back'), { type: 'replace', url: a });
history.update({ url: a }); // webNavigation commit
update(a, 'returned', { back: 'second' });
assert.deepEqual(history.go('forward'), { type: 'replace', url: b });
history.cancel(); // stopped load
assert.deepEqual(history.go('forward'), { type: 'replace', url: b });
update(b, 'new');
assert(!history.canGo('forward'));
assert.deepEqual(history.go('back'), { type: 'replace', url: a });
update(a, 'again');
update(a + '#hash', 'hash', { back: 'again' });
assert(!history.canGo('forward'));
history.hostEntryChanged();
assert.deepEqual(history.go('back'), { type: 'replace', url: a });
update(a, 'hash'); // a replacement can reuse the outgoing key
assert.deepEqual(history.go('forward'), { type: 'replace', url: a + '#hash' });
console.log('PASS native history, cross-site traversal, branching and host isolation');
