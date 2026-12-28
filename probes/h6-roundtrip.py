#!/usr/bin/env python3
"""Installed package, real TUI, one public session; never edits session JSONL."""
import ast
import hashlib
import json
import os
import pathlib
import pty
import shutil
import signal
import struct
import subprocess
import tempfile
import time
import fcntl
import termios

REPO = pathlib.Path(__file__).resolve().parent.parent
# Load only the existing harness definitions, never its independent-session cases.
source = ast.parse((REPO / 'probes/h3-production.py').read_text())
cut = next(i for i, node in enumerate(source.body) if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'run' for t in node.targets))
exec(compile(ast.Module(body=source.body[:cut], type_ignores=[]), 'h3-production.py:definitions', 'exec'))
PREFIX = 'h6-roundtrip'
for stale in RAW.glob(PREFIX + '*'):
    if stale.is_file(): stale.unlink()
run = None
host_live = False
created_roots = []
original_mkdtemp = tempfile.mkdtemp
def tracked_mkdtemp(*args, **kwargs):
    root = original_mkdtemp(*args, **kwargs)
    created_roots.append(root)
    return root
tempfile.mkdtemp = tracked_mkdtemp
started = time.monotonic()
result = {'status': 'fail', 'scope': 'Installed tarball; one isolated public session; real native read, TUI authorization, controlled local provider. No production history or model-quality claim.'}

def stop_host():
    global host_live
    if not host_live: return
    try: os.kill(run.pid, signal.SIGKILL)
    except ProcessLookupError: pass
    os.waitpid(run.pid, 0)
    os.close(run.fd)
    host_live = False

def resume(session):
    global host_live
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(run.root)
        environment = isolated_environment(run.home, run.agent)
        environment['H3_PRODUCTION_EVENTS'] = str(run.events_path)
        os.execve(PI, run.command + ['--session', str(session)], environment)
    run.pid, run.fd = pid, fd
    host_live = True
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 48, 140, 0, 0))

def edits(state): return [entry for entry in state['branch'] if entry['type'] == 'context_edit']

try:
    run = Run(); host_live = True
    run.until(lambda: any(e['kind'] == 'loaded' for e in run.events()), 'installed extension loaded')
    run.until(lambda: b'\x1b[?2004h' in run.transcript, 'regular editor')
    loaded = next(e['data'] for e in run.events() if e['kind'] == 'loaded')
    recovery = next(t for t in loaded['tools'] if t['name'] == 'context_recover')
    native = next(t for t in loaded['tools'] if t['name'] == 'read')
    assert recovery['sourceInfo']['path'] == str(ENTRY)
    assert native['sourceInfo']['path'] == 'builtin:read'
    assert loaded['credentialKeys'] == [] and loaded['home'] == str(run.home)
    seed = run.prompt('seed')
    assert sum(e['kind'] == 'tool_result' and e['data']['toolName'] == 'read' for e in seed) == 2
    for _ in range(4): run.prompt('fill')
    run.command_run('/shake', 'Shake pending until the next safe completed execution turn')
    assert len(edits(run.inspect())) == 0
    run.prompt('boundary')
    reduced = run.inspect()
    assert len(edits(reduced)) == 1
    prepare = next(e for e in reduced['branch'] if e.get('customType') == 'pi-context.prepare.v1')
    target = prepare['data']['targets'][0]['targetId']
    run.prompt('wire')
    reads = wire_reads(run.requests[-1])
    assert len(reads) == 2 and 'pi-context: duplicate read reduced' in reads[0] and reads[1] == FIXTURE
    assert FIXTURE not in reads[0], 'reduced read must not retain the complete original body'
    (run.root / 'source.ts').write_text('DISK CHANGED; NOT THE ORIGINAL\n')
    pages = []; cursor = 0
    while True:
        response = tool_result(run.prompt(('context_recover', {'entryId': target, 'cursor': cursor, 'maxBytes': 4096}), 'allow'))
        assert not response.get('isError')
        page = json.loads(response['content'][0]['text'])
        assert page['originalHash'] == FIXTURE_HASH and page['startByte'] == cursor
        assert page['endByte'] - cursor == len(page['text'].encode()) <= 4096
        pages.append(page['text'])
        if page['nextCursor'] is None: break
        assert page['nextCursor'] > cursor
        cursor = page['nextCursor']
    assert len(pages) == 6 and ''.join(pages) == FIXTURE
    run.command_run('/context off', 'Context mode off')
    run.command_run('/context restore', 'Restore pending at next safe completed execution turn', 'allow', restore=True)
    assert len(edits(run.inspect())) == 1
    run.prompt('restore-boundary')
    run.prompt('restored-wire')
    assert wire_reads(run.requests[-1]) == [FIXTURE, FIXTURE]
    restored = run.inspect()
    assert len(edits(restored)) == 2
    assert any(e.get('customType') == 'pi-context.intent.v1' and e['data']['kind'] == 'restore' and e['data']['state'] == 'completed' for e in restored['branch'])
    sessions = list((run.agent / 'sessions').rglob('*.jsonl'))
    assert len(sessions) == 1, 'must resume the sole public host-created session'
    stop_host()
    project = pathlib.Path(os.environ['PI_CONTEXT_PACKAGE_PROJECT'])
    tarball = pathlib.Path(os.environ['PI_CONTEXT_PACKAGE_TARBALL'])
    installed = ENTRY.parent.parent
    npm = ['npm']
    flags = ['--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund']
    subprocess.run(npm + ['uninstall'] + flags + ['@jackice/pi-context'], cwd=project, check=True, capture_output=True)
    assert not installed.exists()
    subprocess.run(npm + ['install'] + flags + [str(tarball)], cwd=project, check=True, capture_output=True)
    assert ENTRY.exists() and hashlib.sha256(ENTRY.read_bytes()).hexdigest() == run.entry_hash
    old_loaded = sum(e['kind'] == 'loaded' for e in run.events())
    offset = len(run.transcript)
    resume(sessions[0])
    run.until(lambda: sum(e['kind'] == 'loaded' for e in run.events()) > old_loaded, 'same-session package reload')
    run.until(lambda: b'\x1b[?2004h' in run.transcript[offset:], 'resumed regular editor')
    resumed = run.inspect()
    assert resumed['sessionId'] == restored['sessionId']
    assert resumed['leafId'] == restored['leafId']
    assert resumed['projection'] == restored['projection'], 'public projection changed across reinstall/resume'
    assert edits(resumed) == edits(restored)
    run.prompt('resumed-wire')
    assert wire_reads(run.requests[-1]) == [FIXTURE, FIXTURE]
    after = run.inspect()
    assert edits(after) == edits(restored), 'resumed session reduced again while mode off'
    result.update(status='pass', sessionId=restored['sessionId'], targetId=target, nativeReadSource=native['sourceInfo'], recoverySource=recovery['sourceInfo'], recoveryPages=len(pages), originalBytes=len(FIXTURE.encode()), originalHash=FIXTURE_HASH, restoredContextEdits=2, resumedContextEdits=len(edits(after)), publicProjectionEquivalent=True, sameSession=True, uninstallAfterRestore=True, sameTarballReinstalled=True, resumedWireOriginalHashes=[hashlib.sha256(t.encode()).hexdigest() for t in wire_reads(run.requests[-1])])
except Exception as error:
    result['error'] = repr(error)
finally:
    cleanup_errors = []
    def cleanup_step(label, action):
        try: action()
        except Exception as error:
            result['status'] = 'fail'
            cleanup_errors.append({'step': label, 'error': repr(error)})
    try:
        if run: cleanup_step('save_evidence', run.save)
    finally:
        try:
            cleanup_step('stop_host', stop_host)
        finally:
            try:
                if run:
                    cleanup_step('shutdown_provider', run.server.shutdown)
                    cleanup_step('close_provider', run.server.server_close)
                    cleanup_step('join_provider', lambda: run.thread.join(timeout=0.5))
            finally:
                tempfile.mkdtemp = original_mkdtemp
                for root in created_roots:
                    cleanup_step('remove_temporary_root', lambda root=root: shutil.rmtree(root))
                result['cleanup'] = {'hostStopped': not host_live, 'rootsRemoved': all(not pathlib.Path(root).exists() for root in created_roots), 'temporaryRoots': created_roots, 'errors': cleanup_errors}
                result['elapsedSeconds'] = round(time.monotonic() - started, 3)
                (RAW / 'h6-roundtrip-summary.json').write_text(json.dumps(result, ensure_ascii=False, indent=2))
                print(json.dumps(result, ensure_ascii=False, indent=2))
if result['status'] != 'pass': raise SystemExit(1)
