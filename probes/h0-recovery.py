#!/usr/bin/env python3
"""H0 only: real isolated Pi CLI + real gate + actual PTY user confirmation."""
import hashlib, http.server, json, os, pathlib, pty, select, signal, struct, tempfile, threading, time, fcntl, termios

REPO = pathlib.Path(__file__).resolve().parent.parent
RAW = REPO / 'docs/evidence/raw'
GATE = REPO.parent / 'pi-approval-gate/index.ts'
PI = os.environ.get('PI_BIN', '/Users/jackice/.bun/bin/pi')
RAW.mkdir(parents=True, exist_ok=True)
fixture = ('原文🙂 original evidence; not current disk\n' * 260) + ('长' * 2000) + '\nEOF\n'
fixture_hash = hashlib.sha256(fixture.encode()).hexdigest()
results = []

def isolated_environment(home, agent, inherited=None):
    # 仅传必要环境；隔离生产 HOME、凭据、Pi 会话和 OMP preload。
    source = os.environ if inherited is None else inherited
    env = {key: source[key] for key in ('PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'SYSTEMROOT') if key in source}
    env.update(HOME=str(home), PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE='1', TERM='xterm-256color', NO_COLOR='1')
    return env

class TerminalReplies:
    """按完整 CSI/OSC 帧应答；跨 read 分片不丢失，也不把标题中的字节当查询。"""
    def __init__(self):
        self.pending = bytearray()
        self.state = 'text'
    def feed(self, data):
        replies = bytearray()
        for byte in data:
            if self.state == 'text':
                if byte == 27: self.state = 'escape'
            elif self.state == 'escape':
                if byte == ord('['): self.state = 'csi'; self.pending.clear()
                elif byte in (ord(']'), ord('P'), ord('_')): self.state = 'string'
                else: self.state = 'text'
            elif self.state == 'csi':
                self.pending.append(byte)
                if 0x40 <= byte <= 0x7e:
                    frame = bytes(self.pending)
                    if frame == b'?u': replies += b'\x1b[?0u'
                    elif frame in (b'c', b'0c'): replies += b'\x1b[?1;2c'
                    self.state = 'text'
            elif self.state == 'string':
                if byte == 7: self.state = 'text'
                elif byte == 27: self.state = 'string_escape'
            elif self.state == 'string_escape':
                self.state = 'text' if byte == ord('\\') else 'string'
        return bytes(replies)

class Run:
    def __init__(self, auth, mode='tui'):
        self.auth, self.mode = auth, mode
        self.root = pathlib.Path(tempfile.mkdtemp(prefix='pi-context-recovery-')).resolve()
        self.agent = self.root / 'agent'; self.agent.mkdir()
        self.home = self.root / 'home'; self.home.mkdir()
        self.terminal = TerminalReplies()
        self.protocol_replies = []
        self.events_path = RAW / f'h0-recovery-{mode}-{auth}-events.jsonl'
        self.events_path.write_text('')
        self.requests = []; self.action = 'seed'; self.step = 0; self.transcript = bytearray()
        self.transcript_path = RAW / f'h0-recovery-{mode}-{auth}-pty.txt'
        self.transcript_path.write_bytes(b'')
        (self.root / 'sample.txt').write_text(fixture)
        owner = self
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                owner.requests.append(payload)
                owner.step += 1
                call = None
                if owner.action == 'seed' and owner.step <= 2:
                    call = ('read', {'path': 'sample.txt'})
                elif owner.action != 'seed' and owner.step == 1:
                    call = owner.action
                delta = {'role': 'assistant', 'content': 'DONE'}
                if call:
                    name, args = call
                    delta = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': f'call-{len(owner.requests)}', 'type': 'function', 'function': {'name': name, 'arguments': json.dumps(args, ensure_ascii=False)}}]}
                self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
                for part, finish in [(delta, None), ({}, 'tool_calls' if call else 'stop')]:
                    self.wfile.write(('data: ' + json.dumps({'id': 'local-h0', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'h0', 'choices': [{'index': 0, 'delta': part, 'finish_reason': finish}]}) + '\n\n').encode())
                self.wfile.write(b'data: [DONE]\n\n')
        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        self.server.block_on_close = False
        (self.agent / 'models.json').write_text(json.dumps({'providers': {'h0-local': {'baseUrl': f'http://127.0.0.1:{self.server.server_port}/v1', 'api': 'openai-completions', 'apiKey': 'fixture-only', 'models': [{'id': 'h0', 'name': 'H0 fixture', 'reasoning': False, 'input': ['text'], 'cost': {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0}, 'contextWindow': 128000, 'maxTokens': 4096}]}}}))
        # regular 是公开的真实 TUI 模式；不启动 fullscreen 首次 Radius 动画。
        (self.agent / 'settings.json').write_text(json.dumps({'approvalGate': {'mode': 'always-ask'}, 'checkForUpdates': False, 'tuiMode': 'regular'}))
        args = [PI, '--agent-dir', str(self.agent), '--session-dir', str(self.agent / 'sessions'), '--no-extensions', '--no-mcp', '-e', str(GATE), '-e', str(REPO / 'probes/h0-recovery-extension.mjs'), '-e', 'builtin:codemode', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--offline', '--tools', 'read,bash,context_recover,codemode', '--model', 'h0-local/h0', '--thinking', 'off', '--approval-arm-ms', '0']
        if mode == 'rpc': args += ['--mode', 'rpc']
        self.command = args
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(self.root)
            env = isolated_environment(self.home, self.agent)
            env.update(H0_RECOVERY_EVENTS=str(self.events_path), H0_RECOVERY_AUTH=auth)
            os.execve(PI, args, env)
        self.pid, self.fd = pid, fd
        # fork 时不持有 HTTP 后台线程，避免子进程继承线程锁状态。
        self.server_thread = threading.Thread(target=lambda: self.server.serve_forever(poll_interval=0.05), daemon=True)
        self.server_thread.start()
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 48, 140, 0, 0))
    def events(self):
        return [json.loads(x) for x in self.events_path.read_text().splitlines() if x]
    def pump(self, duration=0.05):
        ready, _, _ = select.select([self.fd], [], [], duration)
        if ready:
            try: data = os.read(self.fd, 65536)
            except OSError: raise RuntimeError('Pi PTY closed')
            self.transcript += data
            with self.transcript_path.open('ab') as stream: stream.write(data)
            reply = self.terminal.feed(data)
            if reply:
                self.protocol_replies.append(reply.decode())
                os.write(self.fd, reply)
    def until(self, predicate, label, seconds=12):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            answer = predicate()
            if answer: return answer
            self.pump()
            if b'Select authentication method for Radius:' in self.transcript[-12000:]:
                raise AssertionError('unexpected host Radius authentication selector; recovery authorization not reached')
        raise AssertionError('timeout: ' + label)
    def drain(self, duration=0.3):
        deadline = time.monotonic() + duration
        while time.monotonic() < deadline: self.pump(min(0.05, deadline - time.monotonic()))
    def send(self, text): os.write(self.fd, text.encode())
    def prompt(self, action, choice=None):
        self.action, self.step = action, 0
        old = len(self.events()); settled = sum(e['kind'] == 'settled' for e in self.events())
        self.drain()
        self.send('\x1b[200~Run synthetic fixture.\x1b[201~')
        self.drain(0.03)
        self.send('\r')
        if choice is not None:
            if isinstance(action, tuple) and action[0] == 'bash':
                self.until(lambda: b'Dangerous command' in self.transcript[-16000:], 'visible real gate selector')
                self.drain(0.05)
                self.send({'allow': '\r', 'deny': '\x1b[B\r', 'cancel': '\x1b'}[choice])
            else:
                self.until(lambda: any(e['kind'] == 'approval_requested' for e in self.events()[old:]), 'recovery confirmation request')
                self.until(lambda: b'H0 recovery authorization' in self.transcript[-16000:], 'visible recovery selector')
                self.drain(0.03)
                self.send({'allow': '\x1b[B\r', 'deny': '\r', 'cancel': '\x1b'}[choice])
        self.until(lambda: sum(e['kind'] == 'settled' for e in self.events()) > settled, 'agent settled')
        return self.events()[old:]
    def command_run(self, text, choice=None):
        old = len(self.events()); count = len(self.requests)
        self.drain()
        self.send(text + '\r')
        if choice is not None:
            self.until(lambda: any(e['kind'] == 'approval_requested' for e in self.events()[old:]), 'command confirmation')
            self.until(lambda: b'H0 recovery authorization' in self.transcript[-16000:], 'visible command selector')
            self.drain(0.03); self.send({'allow': '\x1b[B\r', 'deny': '\r', 'cancel': '\x1b'}[choice])
        self.until(lambda: any(e['kind'] in ('command_done', 'branch_changed', 'clone_done') for e in self.events()[old:]), 'command completed')
        assert len(self.requests) == count, 'command must not call provider'
        return self.events()[old:]
    def save(self):
        self.transcript_path.write_bytes(self.transcript)
        (RAW / f'h0-recovery-{self.mode}-{self.auth}-requests.json').write_text(json.dumps(self.requests, ensure_ascii=False, indent=2))
        (RAW / f'h0-recovery-{self.mode}-{self.auth}-protocol.json').write_text(json.dumps({'replies': self.protocol_replies, 'environmentKeys': sorted(isolated_environment(self.home, self.agent)), 'homeIsolated': True, 'tuiMode': 'regular'}, ensure_ascii=False, indent=2))
    def close(self):
        started = time.monotonic()
        outcome = {}
        try: os.kill(self.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        def reap():
            try:
                _, status = os.waitpid(self.pid, 0)
                outcome['childReaped'] = True
                outcome['childWaitStatus'] = status
            except ChildProcessError:
                outcome['childReaped'] = True
        reaper = threading.Thread(target=reap, daemon=True)
        reaper.start()
        reaper.join(timeout=0.5)
        outcome.setdefault('childReaped', False)
        os.close(self.fd)
        # shutdown 内部等待不设时限；放在 daemon thread 并有界等待。
        shutdown = threading.Thread(target=self.server.shutdown, daemon=True)
        shutdown.start()
        shutdown.join(timeout=0.5)
        self.server.server_close()
        outcome['httpStopped'] = not shutdown.is_alive() and not self.server_thread.is_alive()
        outcome['elapsedSeconds'] = round(time.monotonic() - started, 4)
        return outcome

def check(name, operation):
    try:
        actual = operation(); results.append({'case': name, 'status': 'pass', 'actual': actual})
    except Exception as exc:
        results.append({'case': name, 'status': 'fail', 'actual': str(exc)}); raise

run = None
probe_started = time.monotonic()
try:
    run = Run('independent')
    run.until(lambda: any(e['kind'] == 'loaded' for e in run.events()), 'loaded')
    # 只驱动真实终端按键，不替换 ctx.ui 或 gate。
    run.until(lambda: b'h0' in run.transcript and b'\x1b[?2004h' in run.transcript, 'interactive editor')
    run.prompt('seed')
    planned = next(e['data'] for e in run.events() if e['kind'] == 'planned')
    entry = planned['targetId']
    (run.root / 'sample.txt').write_text('CURRENT DISK IS NOT ORIGINAL\n')
    def gate_loaded():
        loaded = next(e['data'] for e in run.events() if e['kind'] == 'loaded')
        bash = next(t for t in loaded['tools'] if t['name'] == 'bash')
        assert loaded['mode'] == 'tui' and loaded['hasUI']
        assert bash['sourceInfo']['path'] == str(GATE)
        assert any(t['name'] == 'context_recover' for t in loaded['tools'])
        assert all(loaded['isolation'].values()), loaded['isolation']
        return {'mode': loaded['mode'], 'hasUI': loaded['hasUI'], 'bashSource': bash['sourceInfo'], 'recoveryRegistered': True, 'isolation': loaded['isolation']}
    check('real_gate_loaded', gate_loaded)
    for choice in ('allow', 'deny', 'cancel'):
        sentinel = run.root / ('gate-' + choice)
        events = run.prompt(('bash', {'command': f"printf 'H0_GATE_{choice}' > gate-{choice}"}), choice)
        def gate_result(events=events, choice=choice, sentinel=sentinel):
            result = next(e['data'] for e in events if e['kind'] == 'tool_result' and e['data']['toolName'] == 'bash')
            assert not any(e['kind'].startswith('approval_') for e in events), 'bash approval is not recovery approval'
            if choice == 'allow':
                assert not result['isError'] and sentinel.read_text() == 'H0_GATE_allow'
            else:
                assert result['isError'] and not sentinel.exists()
                assert 'Blocked by approval gate' in result['content'][0]['text']
            return {'choice': choice, 'executed': sentinel.exists(), 'isError': result['isError'], 'result': result['content']}
        check('real_gate_bash_' + choice, gate_result)
    pieces = []
    cursor = 0
    while True:
        events = run.prompt(('context_recover', {'entryId': entry, 'cursor': cursor, 'maxBytes': 4096}), 'allow')
        page = next(e['data']['result'] for e in events if e['kind'] == 'recovery' and e['data']['status'] == 'pass')
        assert page['startByte'] == cursor and page['endByte'] - cursor == len(page['text'].encode()) <= 4096
        assert page['originalHash'] == fixture_hash and page['totalBytes'] == len(fixture.encode())
        assert sum(e['kind'] == 'approval_requested' for e in events) == 1
        pieces.append(page['text'])
        if page['nextCursor'] is None: break
        assert page['nextCursor'] > cursor
        cursor = page['nextCursor']
    def exact():
        recovered = ''.join(pieces)
        assert recovered == fixture
        assert hashlib.sha256(recovered.encode()).hexdigest() == fixture_hash
        return {'pages': len(pieces), 'totalBytes': len(recovered.encode()), 'hash': fixture_hash, 'diskChanged': True}
    check('tool_authorized_exact_utf8_pages', exact)
    for choice, code in [('deny', 'authorization_denied'), ('cancel', 'authorization_cancelled')]:
        events = run.prompt(('context_recover', {'entryId': entry}), choice)
        check('tool_' + choice, lambda events=events, code=code: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == code))
    for cursor in [1, -1, len(fixture.encode()) + 1, 0.5]:
        events = run.prompt(('context_recover', {'entryId': entry, 'cursor': cursor}))
        check('invalid_cursor_' + str(cursor), lambda events=events: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') in ('invalid_cursor', 'invalid_page')))
    def command_pages():
        cursor = 0; pages = []; requests_before = len(run.requests)
        while True:
            events = run.command_run(f'/context recover {entry} {cursor} 4096', 'allow')
            page = next(e['data']['result'] for e in events if e['kind'] == 'recovery' and e['data']['status'] == 'pass')
            assert page['startByte'] == cursor and page['endByte'] - cursor == len(page['text'].encode()) <= 4096
            pages.append(page['text'])
            if page['nextCursor'] is None: break
            assert page['nextCursor'] > cursor
            cursor = page['nextCursor']
        assert ''.join(pages) == fixture
        assert hashlib.sha256(''.join(pages).encode()).hexdigest() == fixture_hash
        assert len(run.requests) == requests_before
        return {'pages': len(pages), 'hash': fixture_hash, 'providerRequestDelta': 0}
    check('command_no_model_authorized_page', command_pages)
    for choice, code in [('deny', 'authorization_denied'), ('cancel', 'authorization_cancelled')]:
        events = run.command_run(f'/context recover {entry}', choice)
        check('command_' + choice, lambda events=events, code=code: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == code))
    for arguments, code in [('1 4096', 'invalid_cursor'), ('-1 4096', 'invalid_cursor'), (f'{len(fixture.encode()) + 1} 4096', 'invalid_cursor'), ('0.5 4096', 'invalid_page'), ('0 3', 'invalid_page'), ('0 16385', 'invalid_page')]:
        events = run.command_run(f'/context recover {entry} {arguments}')
        check('command_invalid_' + arguments.replace(' ', '_'), lambda events=events, code=code: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == code))
    for choice in ('allow', 'deny', 'cancel'):
        events = run.prompt(('codemode', {'code': f'return await tools.context_recover({{entryId: "{entry}", maxBytes: 4096}});'}), choice)
        def nested(events=events, choice=choice):
            result = next(e['data'] for e in events if e['kind'] == 'recovery')
            outer = next(e['data'] for e in events if e['kind'] == 'tool_result' and e['data']['toolName'] == 'codemode')
            assert outer['details']['calls'][0]['name'] == 'context_recover'
            if choice == 'allow':
                assert result['status'] == 'pass' and result['result']['text'].encode() == fixture.encode()[:4096].decode('utf8', errors='ignore').encode()
            else:
                assert result['code'] == ('authorization_denied' if choice == 'deny' else 'authorization_cancelled')
                assert 'result' not in result
                assert fixture[:12] not in json.dumps(outer, ensure_ascii=False)
            return {'choice': choice, 'status': result['status'], 'nestedCall': outer['details']['calls'][0]}
        check('codemode_' + ('authorized' if choice == 'allow' else choice), nested)
    for max_bytes in (3, 16385, 4.5):
        events = run.prompt(('context_recover', {'entryId': entry, 'maxBytes': max_bytes}))
        check('invalid_max_bytes_' + str(max_bytes), lambda events=events: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == 'invalid_page'))
    for target in ('missing-entry', planned['anchorId']):
        events = run.prompt(('context_recover', {'entryId': target}))
        code = 'unverified_ownership' if target == planned['anchorId'] else 'entry_outside_active_branch'
        check('unowned_' + ('anchor' if target == planned['anchorId'] else 'missing'), lambda events=events, code=code: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == code))
    for cursor, max_bytes in ((len(fixture.encode()), 4), (0, 4)):
        events = run.prompt(('context_recover', {'entryId': entry, 'cursor': cursor, 'maxBytes': max_bytes}), 'allow')
        def edge_page(events=events, cursor=cursor, max_bytes=max_bytes):
            page = next(e['data']['result'] for e in events if e['kind'] == 'recovery' and e['data']['status'] == 'pass')
            assert page['startByte'] == cursor and len(page['text'].encode()) <= max_bytes
            if cursor == len(fixture.encode()):
                assert page['text'] == '' and page['nextCursor'] is None
            else:
                assert page['text'] == '原' and page['nextCursor'] == 3
            return page
        check('page_' + ('eof' if cursor else 'minimum_utf8'), edge_page)
    events = run.prompt(('context_recover', {'entryId': entry}), 'allow')
    def default_page():
        page = next(e['data']['result'] for e in events if e['kind'] == 'recovery' and e['data']['status'] == 'pass')
        expected = fixture.encode()[:16384].decode('utf8', errors='ignore')
        assert page['text'] == expected and page['startByte'] == 0
        assert page['endByte'] == len(expected.encode()) == page['nextCursor'] <= 16384
        return {'defaultMaxBytes': 16384, 'endByte': page['endByte'], 'originalHash': page['originalHash']}
    check('page_default_16k', default_page)
    events = run.command_run(f'/h0-recovery-clone {entry}')
    cloned = next(e['data'] for e in events if e['kind'] == 'clone_changed')
    def clone_identity():
        before, after = cloned['before'], cloned['after']
        assert before['sessionId'] != after['sessionId']
        assert before['leafId'] == after['leafId']
        assert before['entries'] == after['entries']
        assert before['originalHash'] == after['originalHash'] == after['anchorHash'] == fixture_hash
        assert before['replacementHash'] == after['replacementHash']
        assert not next(e['data']['result']['cancelled'] for e in events if e['kind'] == 'clone_done')
        return cloned
    check('clone_session_and_owned_identity_inherited', clone_identity)
    clone_session = cloned['after']['sessionId']
    def clone_pages():
        cursor = 0; pages = []; approvals = []
        while True:
            page_events = run.prompt(('context_recover', {'entryId': entry, 'cursor': cursor, 'maxBytes': 4096}), 'allow')
            requests = [e['data'] for e in page_events if e['kind'] == 'approval_requested']
            decisions = [e['data'] for e in page_events if e['kind'] == 'approval_resolved']
            assert len(requests) == len(decisions) == 1
            assert requests[0]['sessionId'] == clone_session and requests[0]['cursor'] == cursor
            assert decisions[0]['choice'] == 'Allow once'
            page = next(e['data']['result'] for e in page_events if e['kind'] == 'recovery' and e['data']['status'] == 'pass')
            assert page['startByte'] == cursor and page['endByte'] - cursor == len(page['text'].encode()) <= 4096
            assert page['originalHash'] == fixture_hash
            pages.append(page['text']); approvals.append(requests[0])
            if page['nextCursor'] is None: break
            assert page['nextCursor'] > cursor
            cursor = page['nextCursor']
        assert ''.join(pages) == fixture
        assert hashlib.sha256(''.join(pages).encode()).hexdigest() == fixture_hash
        return {'sessionId': clone_session, 'pages': len(pages), 'hash': fixture_hash, 'approvals': approvals}
    check('clone_tool_independent_authorized_exact_pages', clone_pages)
    for choice, code in [('deny', 'authorization_denied'), ('cancel', 'authorization_cancelled')]:
        events = run.prompt(('context_recover', {'entryId': entry}), choice)
        check('clone_tool_' + choice, lambda events=events, code=code: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == code))
    clone_request_count = len(run.requests)
    events = run.command_run(f'/context recover {entry} 0 4096', 'allow')
    def clone_command():
        approval = next(e['data'] for e in events if e['kind'] == 'approval_requested')
        page = next(e['data']['result'] for e in events if e['kind'] == 'recovery' and e['data']['status'] == 'pass')
        assert approval['sessionId'] == clone_session and len(run.requests) == clone_request_count
        assert page['text'] == fixture.encode()[:4096].decode('utf8', errors='ignore')
        return {'sessionId': clone_session, 'providerRequestDelta': 0, 'endByte': page['endByte']}
    check('clone_command_fresh_authorization_no_model', clone_command)
    events = run.command_run('/h0-recovery-branch')
    changed = next(e['data'] for e in events if e['kind'] == 'branch_changed')
    assert entry not in changed['activeIds'] and changed['targetStillKnown']
    events = run.prompt(('context_recover', {'entryId': entry}))
    check('off_branch_tool_denied', lambda: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == 'entry_outside_active_branch'))
    events = run.command_run(f'/context recover {entry}')
    check('off_branch_command_denied', lambda: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == 'entry_outside_active_branch'))
    events = run.prompt(('codemode', {'code': f'return await tools.context_recover({{entryId: "{entry}"}});'}))
    check('off_branch_codemode_denied', lambda: next(e['data'] for e in events if e['kind'] == 'recovery' and e['data'].get('code') == 'entry_outside_active_branch'))
    def no_leaks():
        denied = [e['data'] for e in run.events() if e['kind'] == 'recovery' and e['data']['status'] == 'denied']
        assert denied and all('result' not in e and 'text' not in e for e in denied)
        tool_errors = [e['data'] for e in run.events() if e['kind'] == 'tool_result' and e['data']['toolName'] == 'context_recover' and e['data']['isError']]
        assert all(fixture[:12] not in json.dumps(e, ensure_ascii=False) and str(run.root) not in json.dumps(e) for e in tool_errors)
        return {'deniedRecoveries': len(denied), 'errorToolResults': len(tool_errors), 'bodyOrPathLeaked': False}
    check('denials_release_no_body_or_path', no_leaks)
except Exception as exc:
    print(repr(exc), flush=True)
    results.append({'case': 'probe_execution', 'status': 'fail', 'actual': repr(exc)})
finally:
    command = run.command if run else []
    if run:
        run.save()
        loaded = next((e['data'] for e in run.events() if e['kind'] == 'loaded'), None)
        if loaded and not any(r['case'] == 'real_gate_loaded' for r in results):
            bash = next((tool for tool in loaded['tools'] if tool['name'] == 'bash'), {})
            verified = loaded['mode'] == 'tui' and loaded['hasUI'] and bash.get('sourceInfo', {}).get('path') == str(GATE)
            results.append({'case': 'real_gate_loaded', 'status': 'pass' if verified else 'fail', 'actual': {'mode': loaded['mode'], 'hasUI': loaded['hasUI'], 'bashSource': bash.get('sourceInfo')}})
    exercised = {r['case'] for r in results}
    for name in ['real_gate_loaded', 'real_gate_bash_allow', 'real_gate_bash_deny', 'real_gate_bash_cancel', 'tool_authorized_exact_utf8_pages', 'tool_deny', 'tool_cancel', 'command_no_model_authorized_page', 'command_deny', 'command_cancel', 'codemode_authorized', 'codemode_deny', 'codemode_cancel', 'off_branch_tool_denied', 'off_branch_command_denied', 'off_branch_codemode_denied', 'denials_release_no_body_or_path']:
        if name not in exercised: results.append({'case': name, 'status': 'not-run', 'actual': 'Probe stopped before this boundary was exercised.'})
    summary = {'probeId': 'H0-10', 'hostVersion': '1.9.1', 'hostCommit': None, 'packageVersions': {'pi-approval-gate': '0.2.3'}, 'fixtureHash': fixture_hash, 'command': 'python3 probes/h0-recovery.py', 'hostCommand': command, 'expected': 'Authenticated active-branch originals; exact UTF-8 pages; denied/cancelled/off-branch release no original; commands make no model calls', 'actual': results, 'status': 'pass' if results and all(r['status'] == 'pass' for r in results) else 'fail', 'evidencePaths': ['docs/evidence/raw/h0-recovery-tui-independent-events.jsonl', 'docs/evidence/raw/h0-recovery-tui-independent-pty.txt', 'docs/evidence/raw/h0-recovery-tui-independent-requests.json']}
    (RAW / 'h0-recovery-result.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    # 清理之前先保存完整运行结果，清理失败也不丢失此次证据。
    cleanup = run.close() if run else {'childReaped': True, 'httpStopped': True, 'elapsedSeconds': 0}
    summary['cleanup'] = cleanup
    summary['elapsedSeconds'] = round(time.monotonic() - probe_started, 4)
    summary['sourceHashes'] = {str(path.relative_to(REPO.parent)): hashlib.sha256(path.read_bytes()).hexdigest() for path in [GATE, GATE.parent / 'src/dialog.ts', REPO / 'probes/h0-recovery.py', REPO / 'probes/h0-recovery-extension.mjs']}
    summary['evidencePaths'].append('docs/evidence/raw/h0-recovery-tui-independent-protocol.json')
    if not cleanup['childReaped'] or not cleanup['httpStopped']:
        summary['status'] = 'fail'
    (RAW / 'h0-recovery-result.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    print(json.dumps({'status': summary['status'], 'cases': [{k: r[k] for k in ('case', 'status')} for r in results], 'cleanup': cleanup}, ensure_ascii=False), flush=True)
    if summary['status'] != 'pass': raise SystemExit(1)
