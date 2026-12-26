import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAgentHost } from '../../agent-host/lib/server.js';

test('startAgentHost peerDrivers is additive and its driver wins its own keys over the catch-all driver', async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'hive-web-peer-drivers-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const calls = [];
  const driver = {
    owns: key => key.startsWith('agy/'),
    available: () => true,
    agents: async () => [{ id: 'agy', label: 'Antigravity' }],
    sessions: () => [{ key: 'agy/c1', agent: 'agy', label: 'Antigravity', busy: false }],
    describe: key => key === 'agy/c1' ? { key: 'agy/c1', agent: 'agy', label: 'Antigravity', busy: false } : undefined,
    idle: () => true,
    open: async (agent, cwd, sessionId) => { calls.push([agent, cwd, sessionId]); return 'agy/c1'; },
    deliver: async () => ({ accepted: true }),
    read: () => [],
    stop: () => true,
    answer: () => ({}),
    setModel: () => ({}),
    setEffort: () => ({}),
  };
  const host = await startAgentHost({ dataRoot, peerDrivers: [driver] });
  t.after(() => host.close());
  assert.equal(host.hub.peers.describe('agy/c1')?.key, 'agy/c1');
  const around = await host.hub.peers.around({ passive: true });
  assert.ok(around.agents.some(agent => agent.id === 'agy'));
  assert.ok(around.sessions.some(session => session.key === 'agy/c1'));
  assert.equal(await host.hub.peers.open('agy', dataRoot, undefined, undefined), 'agy/c1');
  assert.deepEqual(calls[0], ['agy', dataRoot, undefined]);
});
