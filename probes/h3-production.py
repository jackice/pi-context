#!/usr/bin/env python3
"""Real regular-mode PTY acceptance for src/index.ts; no credentials or session-file edits."""
import ast, hashlib, http.server, json, os, pathlib, pty, select, signal, struct, tempfile, threading, time, fcntl, termios, re

REPO = pathlib.Path(__file__).resolve().parent.parent
RAW = REPO / 'docs/evidence/raw'
ENTRY = pathlib.Path(os.environ.get('PI_CONTEXT_ENTRY', str(REPO / 'src/index.ts'))).resolve()
PREFIX = 'h6-production' if 'PI_CONTEXT_ENTRY' in os.environ else 'h3-production'
PI = os.environ.get('PI_BIN', '/Users/jackice/.bun/bin/pi')
RAW.mkdir(parents=True, exist_ok=True)
# Reuse the H0 protocol and environment implementation without executing its probe.
source = ast.parse((REPO / 'probes/h0-recovery.py').read_text())
shared = ast.Module(body=[node for node in source.body if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name in ('isolated_environment', 'TerminalReplies')], type_ignores=[])
exec(compile(shared, 'h0-recovery.py:shared-protocol', 'exec'))
FIXTURE = 'const evidence = "complete native read 原文🙂";\n' * 400
FIXTURE_HASH = hashlib.sha256(FIXTURE.encode()).hexdigest()
FILLER = 'Evidence-preserving completed execution. ' * 700
RESULTS = []

class Run:
    def __init__(self):
        self.root = pathlib.Path(tempfile.mkdtemp(prefix='pi-context-h3-production-')).resolve()
        self.agent = self.root / 'agent'; self.agent.mkdir()
        self.home = self.root / 'home'; self.home.mkdir()
        (self.root / 'source.ts').write_text(FIXTURE)
        self.events_path = RAW / f'{PREFIX}-events.jsonl'; self.events_path.write_text('')
        self.transcript_path = RAW / f'{PREFIX}-pty.txt'; self.transcript_path.write_bytes(b'')
        self.transcript = bytearray(); self.requests = []; self.protocol = []
        self.entry_hash = hashlib.sha256(ENTRY.read_bytes()).hexdigest()
        self.terminal = TerminalReplies(); self.action = 'seed'; self.step = 0
        owner = self
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                owner.requests.append(payload); owner.step += 1
                call = ('read', {'path': 'source.ts'}) if owner.action == 'seed' and owner.step <= 2 else owner.action if isinstance(owner.action, tuple) and owner.step == 1 else None
                delta = {'role': 'assistant', 'content': FILLER if owner.action == 'fill' else 'DONE'}
                if call:
                    name, args = call
                    delta = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': f'call-{len(owner.requests)}', 'type': 'function', 'function': {'name': name, 'arguments': json.dumps(args, ensure_ascii=False)}}]}
                self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
                for data, finish in [(delta, None), ({}, 'tool_calls' if call else 'stop')]:
                    self.wfile.write(('data: ' + json.dumps({'id': 'h3-local', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'h3', 'choices': [{'index': 0, 'delta': data, 'finish_reason': finish}]}) + '\n\n').encode())
                self.wfile.write(b'data: [DONE]\n\n')
        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True; self.server.block_on_close = False
        (self.agent / 'models.json').write_text(json.dumps({'providers': {'h3-local': {'baseUrl': f'http://127.0.0.1:{self.server.server_port}/v1', 'api': 'openai-completions', 'apiKey': 'fixture-only-not-a-credential', 'models': [{'id': 'h3', 'name': 'H3 local production probe', 'reasoning': False, 'input': ['text'], 'cost': {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0}, 'contextWindow': 128000, 'maxTokens': 100000}]}}}))
        (self.agent / 'settings.json').write_text(json.dumps({'checkForUpdates': False, 'tuiMode': 'regular', 'compaction': {'enabled': False}}))
        self.command = [PI, '--agent-dir', str(self.agent), '--session-dir', str(self.agent / 'sessions'), '--no-extensions', '--no-mcp', '-e', str(ENTRY), '-e', str(REPO / 'probes/h3-production-observer.mjs'), '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--offline', '--tools', 'read,context_recover', '--model', 'h3-local/h3', '--thinking', 'off']
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(self.root)
            environment = isolated_environment(self.home, self.agent)
            environment['H3_PRODUCTION_EVENTS'] = str(self.events_path)
            os.execve(PI, self.command, environment)
        self.pid, self.fd = pid, fd
        self.thread = threading.Thread(target=lambda: self.server.serve_forever(poll_interval=0.05), daemon=True); self.thread.start()
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 48, 140, 0, 0))
    def events(self): return [json.loads(line) for line in self.events_path.read_text().splitlines() if line]
    def pump(self, duration=0.02):
        ready, _, _ = select.select([self.fd], [], [], duration)
        if ready:
            try: data = os.read(self.fd, 65536)
            except OSError: raise RuntimeError('Pi PTY closed')
            self.transcript.extend(data)
            with self.transcript_path.open('ab') as stream: stream.write(data)
            reply = self.terminal.feed(data)
            if reply: self.protocol.append(reply.decode()); os.write(self.fd, reply)
    def until(self, predicate, label, seconds=6):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            value = predicate()
            if value: return value
            self.pump()
            if b'Select authentication method for Radius:' in self.transcript[-12000:]: raise AssertionError('unexpected Radius authentication UI')
        raise AssertionError('timeout: ' + label)
    def drain(self, seconds=0.035):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline: self.pump(min(0.01, deadline-time.monotonic()))
    def send(self, text): os.write(self.fd, text.encode())
    def text_since(self, offset): return re.sub(rb'\x1b\[[0-?]*[ -/]*[@-~]', b'', bytes(self.transcript[offset:])).decode(errors='replace')
    def choose(self, offset, choice, restore=False):
        self.until(lambda: ('Restore reduced context?' if restore else 'Recover original') in self.text_since(offset), 'visible production authorization')
        self.drain()
        self.send(({'allow': '\r', 'deny': '\x1b[B\r', 'cancel': '\x1b'} if restore else {'allow': '\x1b[B\r', 'deny': '\r', 'cancel': '\x1b'})[choice])
    def prompt(self, action, choice=None):
        self.action, self.step = action, 0
        old = len(self.events()); settled = sum(event['kind'] == 'settled' for event in self.events()); offset = len(self.transcript)
        self.drain(); self.send('\x1b[200~Execute isolated production evidence.\x1b[201~'); self.drain(0.01); self.send('\r')
        if choice: self.choose(offset, choice)
        self.until(lambda: sum(event['kind'] == 'settled' for event in self.events()) > settled, 'agent settled')
        return self.events()[old:]
    def command_run(self, command, expected, choice=None, restore=False):
        count = len(self.requests); offset = len(self.transcript)
        self.drain(); self.send(command + '\r')
        if choice: self.choose(offset, choice, restore)
        self.until(lambda: expected in self.text_since(offset), 'command outcome ' + expected)
        self.drain(); assert len(self.requests) == count, 'slash command called model'
        return self.text_since(offset)
    def inspect(self, kind='inspect'):
        old = len(self.events()); self.drain(); self.send('/h3-production-inspect\r')
        return self.until(lambda: next((event['data'] for event in self.events()[old:] if event['kind'] == kind), None), 'public inspection')
    def close(self):
        try: os.kill(self.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        os.waitpid(self.pid, 0); os.close(self.fd)
        self.server.shutdown(); self.server.server_close(); self.thread.join(timeout=0.5)
    def save(self):
        self.transcript_path.write_bytes(self.transcript)
        (RAW / f'{PREFIX}-requests.json').write_text(json.dumps(self.requests, ensure_ascii=False, indent=2))
        (RAW / f'{PREFIX}-protocol.json').write_text(json.dumps({'terminalReplies': self.protocol, 'environmentKeys': sorted(isolated_environment(self.home, self.agent)), 'homeIsolated': True, 'tuiMode': 'regular', 'command': self.command, 'source': str(ENTRY), 'fixtureBytes': len(FIXTURE.encode()), 'fixtureHash': FIXTURE_HASH, 'fillerBytesPerExecution': len(FILLER.encode()), 'protectedExecutionPadding': 4, 'entrySha256AtStart': self.entry_hash, 'entrySha256AtEnd': hashlib.sha256(ENTRY.read_bytes()).hexdigest()}, indent=2))

def check(name, function):
    try:
        actual = function(); RESULTS.append({'case': name, 'status': 'pass', 'actual': actual}); return actual
    except Exception as error:
        RESULTS.append({'case': name, 'status': 'fail', 'actual': str(error)}); raise

def tool_result(events): return next(event['data'] for event in events if event['kind'] == 'tool_result' and event['data']['toolName'] == 'context_recover')
def wire_reads(request): return [message['content'] for message in request['messages'] if message['role'] == 'tool' and message.get('tool_call_id') in ('call-1', 'call-2')]

run = None; started = time.monotonic()
try:
    run = Run()
    run.until(lambda: any(event['kind'] == 'loaded' for event in run.events()), 'production extensions loaded')
    run.until(lambda: b'\x1b[?2004h' in run.transcript, 'real regular-mode editor')
    loaded = next(event['data'] for event in run.events() if event['kind'] == 'loaded')
    def source_check():
        recovery = next(tool for tool in loaded['tools'] if tool['name'] == 'context_recover')
        native = next(tool for tool in loaded['tools'] if tool['name'] == 'read')
        assert recovery['sourceInfo']['path'] == str(ENTRY)
        assert native['sourceInfo']['source'] == 'builtin' and native['sourceInfo']['path'] == 'builtin:read'
        assert loaded['mode'] == 'tui' and loaded['hasUI'] and loaded['credentialKeys'] == []
        return {'recoverySource': recovery['sourceInfo'], 'readSource': native['sourceInfo'], 'credentialKeys': loaded['credentialKeys'], 'homeIsolated': loaded['home'] == str(run.home)}
    check('production_entry_native_read_isolation', source_check)
    seed = run.prompt('seed')
    assert len([event for event in seed if event['kind'] == 'tool_result' and event['data']['toolName'] == 'read']) == 2
    for _ in range(4): run.prompt('fill')
    before = run.inspect()
    assert not any(entry['type'] == 'context_edit' for entry in before['branch'])
    run.command_run('/shake', 'Shake pending until the next safe completed execution turn')
    assert not any(entry['type'] == 'context_edit' for entry in run.inspect()['branch'])
    run.prompt('boundary')
    state = run.inspect()
    prepare = next(entry for entry in state['branch'] if entry.get('customType') == 'pi-context.prepare.v1')
    target = prepare['data']['targets'][0]['targetId']; anchor = prepare['data']['targets'][0]['anchorId']
    assert len([entry for entry in state['branch'] if entry['type'] == 'context_edit']) == 1
    assert any(entry.get('customType') == 'pi-context.intent.v1' and entry['data']['kind'] == 'manual' and entry['data']['state'] == 'completed' for entry in state['branch'])
    check('shake_real_boundary_committed', lambda: {'targetId': target, 'anchorId': anchor, 'contextEdits': 1, 'priorContextEdits': 0, 'fillerBytes': len(FILLER.encode())*4, 'paddingExecutions': 4, 'manualIntent': 'completed'})
    run.prompt('wire')
    def marker_check():
        tools = wire_reads(run.requests[-1]); assert len(tools) == 2
        assert 'pi-context: duplicate read reduced' in tools[0] and FIXTURE not in tools[0]
        assert tools[1] == FIXTURE
        return {'reducedMarker': tools[0], 'anchorHash': hashlib.sha256(tools[1].encode()).hexdigest()}
    check('production_marker_on_actual_wire', marker_check)
    (run.root / 'source.ts').write_text('CURRENT DISK IS NOT ORIGINAL\n')
    for choice in ('allow', 'deny', 'cancel'):
        events = run.prompt(('context_recover', {'entryId': target, 'maxBytes': 4096}), choice)
        result = tool_result(events)
        def recovery_check(result=result, choice=choice):
            if choice == 'allow':
                page = json.loads(result['content'][0]['text'])
                assert page['text'] == FIXTURE.encode()[:4096].decode(errors='ignore') and page['originalHash'] == FIXTURE_HASH
                assert page['startByte'] == 0 and page['endByte'] <= 4096 and not result.get('isError', False)
                return {'choice': choice, 'endByte': page['endByte'], 'originalHash': page['originalHash'], 'diskChanged': True}
            assert result.get('isError') and FIXTURE[:40] not in json.dumps(result, ensure_ascii=False)
            return {'choice': choice, 'error': result['content'], 'bodyAbsent': True}
        check('production_tool_' + choice, recovery_check)
    def complete_tool_pages():
        pages = []; cursor = 0
        while True:
            result = tool_result(run.prompt(('context_recover', {'entryId': target, 'cursor': cursor, 'maxBytes': 4096}), 'allow'))
            page = json.loads(result['content'][0]['text'])
            assert not result.get('isError') and page['startByte'] == cursor
            assert page['endByte'] - cursor == len(page['text'].encode()) <= 4096
            assert page['originalHash'] == FIXTURE_HASH
            pages.append(page['text'])
            if page['nextCursor'] is None: break
            assert page['nextCursor'] > cursor
            cursor = page['nextCursor']
        assert ''.join(pages) == FIXTURE
        return {'pages': len(pages), 'bytes': len(''.join(pages).encode()), 'sha256': hashlib.sha256(''.join(pages).encode()).hexdigest(), 'diskChanged': True}
    check('production_tool_all_pages_exact_utf8', complete_tool_pages)
    for choice in ('allow', 'deny', 'cancel'):
        count = len(run.requests)
        text = run.command_run('/context recover ' + target, '"entryId"' if choice == 'allow' else 'Recovery refused or unavailable', choice)
        def command_check(choice=choice, text=text):
            assert len(run.requests) == count
            if choice == 'allow':
                assert FIXTURE_HASH in text and 'originalHash' in text and 'const evidence' in text
            else: assert FIXTURE[:40] not in text
            return {'choice': choice, 'providerRequestDelta': 0, 'bodyReleased': choice == 'allow'}
        check('production_command_' + choice, command_check)
    count = len(run.requests)
    command_cursor = len(FIXTURE.encode()[:16384].decode(errors='ignore').encode())
    text = run.command_run(f'/context recover {target} {command_cursor}', '"entryId"', 'allow')
    assert str(command_cursor) in text and FIXTURE_HASH in text
    check('production_command_second_page', lambda: {'cursor': command_cursor, 'providerRequestDelta': len(run.requests)-count, 'hashDisplayed': FIXTURE_HASH})
    for name, entry in [('unowned', anchor), ('missing', 'missing-entry')]:
        events = run.prompt(('context_recover', {'entryId': entry}))
        result = tool_result(events)
        assert result.get('isError') and result['content'][0]['text'] == 'recovery_unavailable'
        check('production_tool_' + name + '_rejected', lambda result=result: {'isError': result['isError'], 'content': result['content']})
        count = len(run.requests)
        run.command_run('/context recover ' + entry, 'Recovery refused or unavailable')
        check('production_command_' + name + '_rejected', lambda: {'providerRequestDelta': len(run.requests)-count, 'bodyReleased': False})
    run.command_run('/context off', 'Context mode off')
    run.command_run('/context restore', 'Restore pending at next safe completed execution turn', 'allow', restore=True)
    pending = run.inspect()
    assert len([entry for entry in pending['branch'] if entry['type'] == 'context_edit']) == 1
    run.prompt('restore-boundary')
    restored = run.inspect()
    assert len([entry for entry in restored['branch'] if entry['type'] == 'context_edit']) == 2
    run.prompt('restored-wire')
    def restored_check():
        assert wire_reads(run.requests[-1]) == [FIXTURE, FIXTURE]
        assert any(entry.get('customType') == 'pi-context.intent.v1' and entry['data']['kind'] == 'restore' and entry['data']['state'] == 'completed' for entry in restored['branch'])
        return {'mode': 'off', 'confirmed': True, 'deferredUntilBoundary': True, 'wireOriginalHashes': [hashlib.sha256(text.encode()).hexdigest() for text in wire_reads(run.requests[-1])]}
    check('off_restore_confirm_boundary_exact_wire', restored_check)
    old = len(run.events()); run.send('/h3-production-branch\r')
    changed = run.until(lambda: next((event['data'] for event in run.events()[old:] if event['kind'] == 'branch_changed'), None), 'public branch navigation')
    assert target not in [entry['id'] for entry in changed['branch']]
    result = tool_result(run.prompt(('context_recover', {'entryId': target})))
    assert result.get('isError') and result['content'][0]['text'] == 'recovery_unavailable'
    check('production_nonbranch_tool_rejected', lambda: {'content': result['content'], 'isError': result['isError'], 'targetAbsentFromBranch': True})
    run.command_run('/context recover ' + target, 'Recovery refused or unavailable')
    check('production_nonbranch_command_rejected', lambda: {'providerRequestDelta': 0, 'bodyReleased': False})
except Exception as error:
    RESULTS.append({'case': 'probe_execution', 'status': 'fail', 'actual': repr(error)})
finally:
    if run: run.save(); run.close()
    summary = {'status': 'pass' if RESULTS and all(item['status'] == 'pass' for item in RESULTS) else 'fail', 'elapsedSeconds': round(time.monotonic()-started, 3), 'results': RESULTS}
    (RAW / f'{PREFIX}-summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if summary['status'] != 'pass': raise SystemExit(1)
