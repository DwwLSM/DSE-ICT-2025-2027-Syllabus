/**
 * Shared Python 3 Evaluation Harness (Consumed by Browser Pyodide Worker & Tested in CI)
 *
 * State Invariants:
 * - Compiles student code once upfront so syntax errors fail fast with exact line numbers across all modes.
 * - Function mode (`call` + `expected_return`): executes student code once in a fresh namespace and checks strict value + type equality (`actual == expected and type(actual) is type(expected)`).
 * - I/O-stream & pre-defined-globals mode (`stdin?`, `setup_code?`, `expected_stdout`): executes EVERY test case inside a brand-new isolated namespace (`tc_ns`), runs `setup_code` (if present) prior to student code so global mutations never leak across cases, binds `sys.stdin` to `io.StringIO(stdin)` with a prompt-suppressing `input()` that raises `EOFError` on read-past-EOF, and compares normalized stdout (trailing spaces/tabs per line + trailing blank lines trimmed).
 * - Never leaks `stdin`, `setupCode`, `expectedStdout`, `call`, or `expectedRepr` for `hidden: true` test cases.
 *
 * Ownership & Boundaries:
 * - Pure string constant defining `_ict_run_harness(student_code, cases_json)` imported by `client/src/runtime/pythonWorker.ts` and verified directly by Vitest.
 *
 * Concurrency & Performance:
 * - Caps captured stdout per case at 4,000 characters; runaway loops are terminated externally by `BrowserPythonRunner` (`worker.terminate()`).
 *
 * Non-Goals / Anti-Patterns:
 * - Never execute untrusted student code on the Node.js production server; this harness runs exclusively inside the user's browser Web Worker (Pyodide) and offline unit tests.
 */

export const PYTHON_HARNESS_DEFINITIONS = `
import builtins
import io
import json
import sys
import traceback

def _ict_normalize_stdout(raw):
    lines = [
        line.rstrip(' \\t')
        for line in str(raw).replace('\\r\\n', '\\n').replace('\\r', '\\n').split('\\n')
    ]
    while lines and lines[-1] == '':
        lines.pop()
    return '\\n'.join(lines)

def _ict_make_stdin_input(stdin_buf):
    def _ict_input(prompt=''):
        # Discard interactive prompt string so prompts never pollute graded stdout or hang workers
        line = stdin_buf.readline()
        if line == '':
            raise EOFError(
                'EOF when reading a line (your program called input() more times than the provided input lines)'
            )
        return line.rstrip('\\r\\n')
    return _ict_input

def _ict_run_harness(student_code, cases_json):
    results = []
    top_stdout = ''
    top_error = None

    try:
        compiled_student = compile(student_code, '<student_code>', 'exec')
    except SyntaxError as se:
        line_info = f" (line {se.lineno})" if se.lineno else ""
        return json.dumps({
            'ok': False,
            'error': f"SyntaxError{line_info}: {se.msg}",
            'stdout': '',
            'testResults': [],
        })

    cases = json.loads(cases_json)
    fn_ns = None
    fn_exec_failed = False

    prev_stdout = sys.stdout
    prev_stdin = sys.stdin
    prev_input = builtins.input

    try:
        for tc in cases:
            name = tc['name']
            hidden = bool(tc.get('hidden', False))
            is_io = 'expected_stdout' in tc and tc['expected_stdout'] is not None

            if is_io:
                has_stdin = tc.get('stdin') is not None
                stdin_text = str(tc['stdin']) if has_stdin else ''
                setup_code = str(tc['setup_code']) if tc.get('setup_code') is not None else ''
                expected_stdout = str(tc['expected_stdout'])

                stdin_buf = io.StringIO(stdin_text)
                stdout_buf = io.StringIO()
                custom_input = _ict_make_stdin_input(stdin_buf)
                tc_builtins = dict(builtins.__dict__)
                tc_builtins['input'] = custom_input
                tc_ns = {'__builtins__': tc_builtins}

                try:
                    sys.stdin = stdin_buf
                    builtins.input = custom_input

                    if setup_code.strip():
                        # Isolate any setup output from student stdout
                        sys.stdout = io.StringIO()
                        exec(compile(setup_code, '<setup_code>', 'exec'), tc_ns)

                    sys.stdout = stdout_buf
                    exec(compiled_student, tc_ns)

                    actual_stdout = stdout_buf.getvalue()[:4000]
                    passed = _ict_normalize_stdout(actual_stdout) == _ict_normalize_stdout(expected_stdout)
                    entry = {
                        'kind': 'io',
                        'name': name,
                        'hidden': hidden,
                        'passed': passed,
                    }
                    if not hidden:
                        if has_stdin:
                            entry['stdin'] = stdin_text
                        if setup_code.strip():
                            entry['setupCode'] = setup_code
                        entry['expectedStdout'] = expected_stdout
                        entry['actualStdout'] = actual_stdout
                    elif not passed:
                        entry['error'] = 'Output did not match expected stdout'
                    results.append(entry)
                except Exception as exc:
                    actual_stdout = stdout_buf.getvalue()[:4000]
                    entry = {
                        'kind': 'io',
                        'name': name,
                        'hidden': hidden,
                        'passed': False,
                        'error': f"{type(exc).__name__}: {exc}",
                    }
                    if not hidden:
                        if has_stdin:
                            entry['stdin'] = stdin_text
                        if setup_code.strip():
                            entry['setupCode'] = setup_code
                        entry['expectedStdout'] = expected_stdout
                        entry['actualStdout'] = actual_stdout
                    results.append(entry)
                finally:
                    sys.stdin = prev_stdin
                    sys.stdout = prev_stdout
                    builtins.input = prev_input
            else:
                # Function mode (backwards-compatible with all existing call + expected_return items)
                if fn_ns is None and not fn_exec_failed:
                    fn_stdout_buf = io.StringIO()
                    fn_stdin_buf = io.StringIO('')
                    fn_input = _ict_make_stdin_input(fn_stdin_buf)
                    fn_builtins = dict(builtins.__dict__)
                    fn_builtins['input'] = fn_input
                    fn_ns = {'__builtins__': fn_builtins}
                    try:
                        sys.stdin = fn_stdin_buf
                        sys.stdout = fn_stdout_buf
                        builtins.input = fn_input
                        exec(compiled_student, fn_ns)
                        top_stdout = fn_stdout_buf.getvalue()[:4000]
                    except Exception as exc:
                        fn_exec_failed = True
                        top_stdout = fn_stdout_buf.getvalue()[:4000]
                        top_error = ''.join(traceback.format_exception_only(type(exc), exc)).strip()
                    finally:
                        sys.stdin = prev_stdin
                        sys.stdout = prev_stdout
                        builtins.input = prev_input

                if fn_exec_failed:
                    break

                call_expr = tc['call']
                exp_src = tc['expected_return']
                call_stdout_buf = io.StringIO()
                call_stdin_buf = io.StringIO('')
                call_input = _ict_make_stdin_input(call_stdin_buf)
                try:
                    sys.stdin = call_stdin_buf
                    sys.stdout = call_stdout_buf
                    builtins.input = call_input
                    actual = eval(call_expr, fn_ns)
                    expected = eval(exp_src, {})
                    extra_out = call_stdout_buf.getvalue()
                    if extra_out and len(top_stdout) < 4000:
                        top_stdout = (top_stdout + extra_out)[:4000]
                    passed = (actual == expected) and (type(actual) is type(expected))
                    entry = {
                        'kind': 'function',
                        'name': name,
                        'hidden': hidden,
                        'passed': passed,
                    }
                    if not hidden:
                        entry['call'] = call_expr
                        entry['expectedRepr'] = repr(expected)
                        entry['actualRepr'] = repr(actual)
                    elif not passed:
                        entry['error'] = f"Unexpected return value (got {type(actual).__name__})"
                    results.append(entry)
                except Exception as exc:
                    extra_out = call_stdout_buf.getvalue()
                    if extra_out and len(top_stdout) < 4000:
                        top_stdout = (top_stdout + extra_out)[:4000]
                    entry = {
                        'kind': 'function',
                        'name': name,
                        'hidden': hidden,
                        'passed': False,
                        'error': f"{type(exc).__name__}: {exc}",
                    }
                    if not hidden:
                        entry['call'] = call_expr
                        try:
                            entry['expectedRepr'] = repr(eval(exp_src, {}))
                        except Exception:
                            entry['expectedRepr'] = exp_src
                    results.append(entry)
                finally:
                    sys.stdin = prev_stdin
                    sys.stdout = prev_stdout
                    builtins.input = prev_input
    finally:
        sys.stdin = prev_stdin
        sys.stdout = prev_stdout
        builtins.input = prev_input

    return json.dumps({
        'ok': top_error is None,
        'error': top_error,
        'stdout': top_stdout,
        'testResults': results,
    })
`;

export const PYTHON_WORKER_HARNESS_SCRIPT = `${PYTHON_HARNESS_DEFINITIONS}
_ict_run_harness(_ict_code, _ict_cases_json)
`;
