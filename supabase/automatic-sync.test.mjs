import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutomaticSync } from './automatic-sync.mjs';

function fixture({ conflicts = 0, localOnly = 1, cloudOnly = 1, attachmentError = null } = {}) {
  const calls = [];
  let previews = 0;
  const sync = {
    async preview() {
      previews++;
      return {
        totals: { conflicts, localOnly, cloudOnly },
        modules: [{ moduleKey: 'agenda', identical: ['same'], localOnly: [{ id: 'local' }], cloudOnly: [{ id: 'remote' }] }]
      };
    },
    async publishLocalOnly() { calls.push('publish'); return { count: localOnly }; },
    async applyCloudOnly() { calls.push('download'); return { count: cloudOnly }; }
  };
  const attachmentSync = {
    async publishRecord(moduleKey, id) { calls.push('attach-up:' + id); if (attachmentError) throw new Error(attachmentError); return { uploaded: 0 }; },
    async applyRecord(moduleKey, id) { calls.push('attach-down:' + id); return { downloaded: 0 }; }
  };
  const statuses = [];
  const runner = createAutomaticSync({
    sync, attachmentSync, onStatus: (value) => statuses.push(value),
    target: { navigator: { onLine: true }, addEventListener() {}, removeEventListener() {} },
    setTimer: () => 1, clearTimer() {}
  });
  return { runner, calls, statuses, get previews() { return previews; } };
}

test('automatically publishes and downloads missing records and checks attachments', async () => {
  const f = fixture();
  f.runner.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.calls.includes('publish'));
  assert.ok(f.calls.includes('download'));
  assert.ok(f.calls.includes('attach-up:same'));
  assert.equal(f.runner.lastResult.uploaded, 1);
  f.runner.stop();
});

test('pauses all automatic transfers when conflicts exist', async () => {
  const f = fixture({ conflicts: 1 });
  f.runner.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.calls, []);
  assert.equal(f.runner.lastResult.paused, true);
  f.runner.stop();
});

test('reports attachment setup errors without undoing record synchronization', async () => {
  const f = fixture({ attachmentError: 'private bucket not configured' });
  f.runner.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.calls.includes('publish'));
  assert.match(f.runner.lastResult.attachmentWarning, /private bucket/);
  f.runner.stop();
});

test('does not run while offline and completes one safe cycle after an online event', async () => {
  const listeners = {};
  const calls = [];
  const target = {
    navigator: { onLine: false },
    addEventListener(name, fn) { listeners[name] = fn; },
    removeEventListener() {}
  };
  const runner = createAutomaticSync({
    sync: {
      async preview() { calls.push('preview'); return { totals: { conflicts: 0, localOnly: 0, cloudOnly: 0 }, modules: [] }; },
      async publishLocalOnly() { calls.push('publish'); return { count: 0 }; },
      async applyCloudOnly() { calls.push('download'); return { count: 0 }; }
    },
    target, setTimer: () => 1, clearTimer() {}
  });
  runner.start();
  assert.equal(calls.length, 0);
  target.navigator.onLine = true;
  listeners.online();
  await new Promise(resolve => setImmediate(resolve));
  // One preview checks differences; the second verifies the completed cycle.
  assert.equal(calls.filter(call => call === 'preview').length, 2);
  assert.equal(calls.filter(call => call === 'publish').length, 0);
  assert.equal(calls.filter(call => call === 'download').length, 0);
  runner.stop();
});
