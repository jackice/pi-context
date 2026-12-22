import { describe, expect, test } from 'bun:test';
import type { HostEntry } from '../../src/integration/journal.ts';
import { parseContextCommand, parseShakeCommand, resolveSessionIntent } from '../../src/commands.ts';

function intent(
  id: string,
  parentId: string | null,
  data: Record<string, unknown>,
  customType = 'pi-context.intent.v1',
): HostEntry {
  return { id, parentId, type: 'custom', customType, data };
}

describe('context command parser', () => {
  test('parses status, mode, cancellation, restore, and recover', () => {
    expect(parseContextCommand('')).toEqual({ kind: 'status' });
    expect(parseContextCommand('status')).toEqual({ kind: 'status' });
    for (const mode of ['off', 'observe', 'auto']) expect(parseContextCommand(mode)).toEqual({ kind: 'mode', mode });
    expect(parseContextCommand('restore cancel')).toEqual({ kind: 'cancel' });
    expect(parseContextCommand('restore')).toEqual({ kind: 'restore' });
    expect(parseContextCommand('restore target-1')).toEqual({ kind: 'restore', targetIds: ['target-1'] });
    expect(parseContextCommand('recover entry-1')).toEqual({ kind: 'recover', entryId: 'entry-1', cursor: 0 });
    expect(parseContextCommand('recover entry-1 4096')).toEqual({ kind: 'recover', entryId: 'entry-1', cursor: 4096 });
  });

  test('accepts whitespace and safe decimal byte offsets without interpreting text code points', () => {
    expect(parseContextCommand(' \t\n ')).toEqual({ kind: 'status' });
    expect(parseContextCommand(' \t observe \n')).toEqual({ kind: 'mode', mode: 'observe' });
    for (const cursor of ['0', '3', '4', '16384', String(Number.MAX_SAFE_INTEGER)]) {
      expect(parseContextCommand(`recover entry_1 ${cursor}`)).toEqual({ kind: 'recover', entryId: 'entry_1', cursor: Number(cursor) });
    }
  });

  test('rejects noncanonical byte offsets and path-like or quoted identifiers', () => {
    for (const id of ['../secret', '/tmp/secret', 'a/b', 'a\\b', 'https://example.com/a', 'file:///secret', '.', '..', '--entry', 'a.b', 'a%2Fb', 'a:b', 'a?b', 'a#b', '"entry"', "'entry'", '🙂', 'entry\u0000']) {
      expect(parseContextCommand(`recover ${id}`)).toBeUndefined();
      expect(parseContextCommand(`restore ${id}`)).toBeUndefined();
    }
    for (const cursor of ['-0', '+1', '01', '0x10', '1e2', 'Infinity', 'NaN', '9007199254740992', '１', '٣']) {
      expect(parseContextCommand(`recover a ${cursor}`)).toBeUndefined();
    }
  });

  test('rejects unknown, extra, malformed ids, and invalid UTF-8 byte cursor forms', () => {
    for (const args of ['wat', 'status extra', 'off extra', 'auto extra', 'mode', 'mode off', 'cancel', 'restore a b', 'restore ../secret', 'restore https://host/x', 'restore a/b', 'recover', 'recover a extra', 'recover a -1', 'recover a 1.5', 'recover a 1 3', 'recover a 0 4 extra']) {
      expect(parseContextCommand(args)).toBeUndefined();
    }
  });
});

describe('shake command parser', () => {
  test('parses preview, schedule, and cancel with no extras', () => {
    expect(parseShakeCommand('')).toEqual({ kind: 'schedule' });
    expect(parseShakeCommand('preview')).toEqual({ kind: 'preview' });
    expect(parseShakeCommand('schedule')).toEqual({ kind: 'schedule' });
    expect(parseShakeCommand('cancel')).toEqual({ kind: 'cancel' });
    for (const args of ['preview extra', 'schedule now', 'cancel extra', 'unknown']) expect(parseShakeCommand(args)).toBeUndefined();
  });
});

describe('session intent resolution', () => {
  test('uses only the latest valid intent on the actual ancestor chain', () => {
    const branch: readonly HostEntry[] = [
      intent('root', null, { schemaVersion: 1, requestId: 'm1', kind: 'manual', state: 'pending', targetIds: ['a'] }),
      intent('mode', 'root', { schemaVersion: 1, requestId: 'mode-1', kind: 'mode', state: 'completed', mode: 'observe' }),
      intent('cancel', 'mode', { schemaVersion: 1, requestId: 'm1', kind: 'manual', state: 'cancelled', targetIds: ['a'] }),
      // This marker is in the provided branch but is not an ancestor of the active leaf.
      intent('orphan', null, { schemaVersion: 1, requestId: 'r-fake', kind: 'restore', state: 'pending', targetIds: ['fake'] }),
      intent('restore', 'cancel', { schemaVersion: 1, requestId: 'r1', kind: 'restore', state: 'pending', targetIds: ['a'] }),
    ];
    expect(resolveSessionIntent(branch)).toEqual({
      mode: 'observe',
      manual: { requestId: 'm1', state: 'cancelled', targetIds: ['a'] },
      restore: { requestId: 'r1', state: 'pending', targetIds: ['a'] },
    });
  });

  test('ignores malformed or unknown-schema markers and survives replay cancellation', () => {
    const branch: readonly HostEntry[] = [
      intent('root', null, { schemaVersion: 1, requestId: 'm1', kind: 'manual', state: 'pending' }),
      intent('unknown', 'root', { schemaVersion: 2, requestId: 'm2', kind: 'manual', state: 'pending' }),
      intent('bad', 'unknown', { schemaVersion: 1, requestId: 'm3', kind: 'manual', state: 'pending', extra: true }),
      intent('cancel', 'bad', { schemaVersion: 1, requestId: 'm1', kind: 'manual', state: 'cancelled' }),
    ];
    expect(resolveSessionIntent(branch)).toEqual({ manual: { requestId: 'm1', state: 'cancelled' } });
  });

  test('ignores fake message markers, unknown custom types, and malformed exact schemas', () => {
    const valid = { schemaVersion: 1, requestId: 'r1', kind: 'restore', state: 'pending', targetIds: ['a'] };
    const malformed: readonly unknown[] = [
      null, [], 'marker', {}, { ...valid, schemaVersion: 2 }, { ...valid, requestId: '' },
      { ...valid, state: 'applied' }, { ...valid, kind: 'shake' }, { ...valid, targetIds: [1] },
      { ...valid, targetIds: ['a', 'a'] }, { ...valid, targetIds: ['../secret'] },
      { ...valid, mode: 'auto' }, { ...valid, unknown: true },
      { schemaVersion: 1, requestId: 'm1', kind: 'mode', state: 'completed', mode: 'on' },
      { schemaVersion: 1, requestId: 'm1', kind: 'mode', state: 'completed' },
    ];
    for (const data of malformed) expect(resolveSessionIntent([ { ...intent('only', null, {}), data } ])).toEqual({});
    expect(resolveSessionIntent([intent('only', null, valid, 'pi-context.intent.v2')])).toEqual({});
    expect(resolveSessionIntent([{ id: 'only', parentId: null, type: 'message', customType: 'pi-context.intent.v1', data: valid, message: { content: [{ type: 'text', text: JSON.stringify(valid) }] } }])).toEqual({});
  });

  test('never enables cancelled or pending mode changes and keeps complete manual states visible', () => {
    const mode = { schemaVersion: 1, requestId: 'mode-1', kind: 'mode', mode: 'auto' };
    for (const state of ['pending', 'cancelled']) expect(resolveSessionIntent([intent('mode', null, { ...mode, state })])).toEqual({});
    expect(resolveSessionIntent([intent('mode', null, { ...mode, state: 'completed' })])).toEqual({ mode: 'auto' });
    expect(resolveSessionIntent([intent('manual', null, { schemaVersion: 1, requestId: 'm1', kind: 'manual', state: 'completed' })])).toEqual({ manual: { requestId: 'm1', state: 'completed' } });
  });

  test('switching to an earlier leaf or replaying a serialized branch does not resurrect cancellation', () => {
    const branch: readonly HostEntry[] = [
      intent('pending', null, { schemaVersion: 1, requestId: 'm1', kind: 'manual', state: 'pending' }),
      intent('cancel', 'pending', { schemaVersion: 1, requestId: 'm1', kind: 'manual', state: 'cancelled' }),
      { id: 'leaf', parentId: 'cancel', type: 'message' },
    ];
    expect(resolveSessionIntent(JSON.parse(JSON.stringify(branch)) as readonly HostEntry[])).toEqual({ manual: { requestId: 'm1', state: 'cancelled' } });
    expect(resolveSessionIntent([branch[0]!])).toEqual({ manual: { requestId: 'm1', state: 'pending' } });
    expect(resolveSessionIntent([])).toEqual({});
  });

  test('fails closed for broken, cyclic, duplicate, or reordered active ancestry', () => {
    const data = { schemaVersion: 1, requestId: 'mode-1', kind: 'mode', state: 'completed', mode: 'auto' };
    expect(resolveSessionIntent([intent('leaf', 'missing', data)])).toEqual({});
    expect(resolveSessionIntent([intent('leaf', 'leaf', data)])).toEqual({});
    expect(resolveSessionIntent([intent('root', null, data), intent('root', null, data)])).toEqual({});
    expect(resolveSessionIntent([intent('child', 'root', data), { id: 'root', parentId: null, type: 'message' }, { id: 'leaf', parentId: 'child', type: 'message' }])).toEqual({});
  });

  test('reload with a later pending state selects the later legal state', () => {
    const branch: readonly HostEntry[] = [
      intent('root', null, { schemaVersion: 1, requestId: 'r1', kind: 'restore', state: 'pending', targetIds: ['a'] }),
      intent('cancel', 'root', { schemaVersion: 1, requestId: 'r1', kind: 'restore', state: 'cancelled', targetIds: ['a'] }),
      intent('reload', 'cancel', { schemaVersion: 1, requestId: 'r2', kind: 'restore', state: 'pending', targetIds: ['b'] }),
    ];
    expect(resolveSessionIntent(branch)).toEqual({ restore: { requestId: 'r2', state: 'pending', targetIds: ['b'] } });
  });
});
