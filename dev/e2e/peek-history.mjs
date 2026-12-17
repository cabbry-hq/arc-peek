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
assert.deepEqual(history.go('back'), { type: 'traverse', key: 'first', delta: -1 });
update(a, 'first', { forward: 'second' });
assert.deepEqual(history.go('forward'), { type: 'traverse', key: 'second', delta: 1 });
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
assert.deepEqual(history.go('back'), { type: 'restate', url: a });
update(a, 'hash'); // a replacement can reuse the outgoing key
assert.deepEqual(history.go('forward'), { type: 'restate', url: a + '#hash' });

// Kept out of the tab's history: each new page replaces the entry, reusing
// its key, and the page announces it first with `push`.
const kept = new PeekHistory();
const c = 'https://c.test/';
const keep = (url, rest) => kept.update({ url, history: { key: 'only', ...rest } });
keep(a);
keep(a, { push: true });
assert.equal(keep(b, { replace: true }), false, 'a converted push adds nothing native');
keep(b); // pageshow
keep(b, { push: true });
keep(c, { replace: true });
assert.deepEqual(kept.go('back'), { type: 'replace', url: b }, 'the reused key is no shortcut');
keep(b, { replace: true });
assert.deepEqual(kept.go('back'), { type: 'replace', url: a });
keep(a, { replace: true });
assert.deepEqual(kept.go('forward'), { type: 'replace', url: b });
keep(b, { replace: true });
keep(b, { push: true });
assert.deepEqual(kept.go('back'), { type: 'replace', url: a }, 'Back wins over a pending push');
keep(a, { replace: true });
keep(a, { replace: true }); // a genuine replacement stays one step
assert(kept.canGo('forward'));
keep(a, { push: true });
keep(c, { replace: true });
assert(!kept.canGo('forward'), 'a new step discards Forward');
assert.deepEqual(kept.go('back'), { type: 'replace', url: a });

// A step Back that never commits (a 204) is forgotten: the next page is a new
// step after the one shown, not a replacement of the step that failed.
const failing = new PeekHistory();
const d = 'https://d.test/';
const step = (url, rest) => failing.update({ url, history: { key: 'only', ...rest } });
step(a);
for (const url of [b, c]) {
  step(failing.snapshot().urls.at(-1), { push: true });
  step(url, { replace: true });
}
assert.deepEqual(failing.snapshot(), { urls: [a, b, c], index: 2 });
assert.deepEqual(failing.go('back'), { type: 'replace', url: b });
failing.failed(b + '#ignored');
step(c, { push: true });
step(d, { replace: true });
assert.deepEqual(failing.snapshot(), { urls: [a, b, c, d], index: 3 }, 'a failed Back leaves the steps alone');
assert.deepEqual(failing.go(-3), { type: 'replace', url: a }, 'history.go(-3) from the page');
step(a, { replace: true });
assert.deepEqual(failing.snapshot().index, 0);
// A pushState that replaceState then refused is no step.
step(a, { push: true });
step(a, { push: false });
step(a + '?param', { replace: true });
assert.deepEqual(failing.snapshot(), { urls: [a + '?param', b, c, d], index: 0 }, 'a refused push replaces nothing but the entry');
// A push from the page still showing supersedes a Back that never came, even
// before the background reports the failure.
const quick = new PeekHistory();
const go = (url, rest) => quick.update({ url, history: { key: 'only', ...rest } });
go(a);
go(a, { push: true });
go(b, { replace: true });
assert.deepEqual(quick.go('back'), { type: 'replace', url: a });
go(b, { push: true }); // still on b: the Back to a got a 204
go(c, { replace: true });
assert.deepEqual(quick.snapshot(), { urls: [a, b, c], index: 2 }, 'a push supersedes a pending Back');

// After the host adds an entry, a same-URL pushState (a modal) is this page's
// own step, and Back closes it natively; only the step back across the
// host's entry is a replacement.
const modal = new PeekHistory();
modal.update({ url: a, history: { key: 'first' } });
modal.update({ url: a, history: { key: 'page', back: 'first' } });
modal.hostEntryChanged();
modal.update({ url: a, history: { key: 'page', back: 'first' } }); // reported again: still crossed
assert.equal(modal.update({ url: a, history: { key: 'modal', back: 'page' } }), true, 'the modal is a new step');
assert.deepEqual(modal.snapshot(), { urls: [a, a, a], index: 2 });
assert.deepEqual(modal.go('back'), { type: 'traverse', key: 'page', delta: -1 }, 'the modal closes natively');
modal.update({ url: a, history: { key: 'page', back: 'first', forward: 'modal' } });
assert.deepEqual(modal.go('back'), { type: 'restate', url: a }, 'reloaded without its state, never traversed across the host');
// Forward from an entry the host's history moved under (the host went Back
// after the tile closed its modal) is a replacement too.
const ahead = new PeekHistory();
ahead.update({ url: a, history: { key: 'page' } });
ahead.update({ url: a, history: { key: 'modal', back: 'page' } });
ahead.update({ url: a, history: { key: 'page', forward: 'modal' } });
ahead.hostEntryChanged();
assert.deepEqual(ahead.go('forward'), { type: 'restate', url: a }, 'never a native step that moves the host');
// Back to a page that answers 204, then the page still showing opens a modal
// before the failure is known: the modal is a new step, Back is over.
const late = new PeekHistory();
late.update({ url: a, history: { key: 'a' } });
late.update({ url: b, history: { key: 'b' } });
assert.deepEqual(late.go('back'), { type: 'replace', url: a });
assert.equal(late.update({ url: b, history: { key: 'b-modal', back: 'b', pushed: true } }), true);
assert.deepEqual(late.snapshot(), { urls: [a, b, b], index: 2 }, 'the modal follows b, a is kept');
assert.deepEqual(late.go('back'), { type: 'traverse', key: 'b', delta: -1 }, 'and closes natively');
// A step pending when the host adds its entry lands past that entry too.
const pending = new PeekHistory();
const z = 'https://a.test/z';
pending.update({ url: z, history: { key: 'z' } });
pending.update({ url: a, history: { key: 'a', back: 'z' } });
pending.update({ url: b, history: { key: 'b' } });
assert.deepEqual(pending.go('back'), { type: 'replace', url: a });
pending.hostEntryChanged();
pending.update({ url: a, history: { key: 'a2', back: 'z' } });
assert.deepEqual(pending.go('back'), { type: 'replace', url: z }, 'the landed step is past the host’s entry');
console.log('PASS native history, cross-site traversal, branching and host isolation; converted pushes; failed steps');
