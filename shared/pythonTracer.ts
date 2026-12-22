/**
 * Shared Python 3 Step-by-Step Execution Tracer (`sys.settrace`)
 *
 * State Invariants:
 * - Emits a JSON payload conforming 1-to-1 to the language-agnostic `ExecutionTrace` contract in `shared/executionTrace.ts`.
 * - Supports all three HKDSE execution modes seamlessly:
 *   1. Standard script / I/O-stream (`stdin` with prompt-suppressing `input()` + step-by-step consumption index + `EOFError` on overrun).
 *   2. Pre-defined globals (`setup_code` executed prior to tracing with an initial `'setup'` snapshot so pre-populated arrays/constants are immediately visible).
 *   3. Function call (`callExpr` evaluated under `sys.settrace` after student definitions execute so call frames, parameters, and return values are stepped cleanly).
 * - Enforces hard step cap (`max_steps`, default 500) by raising a private `_IctStepLimitReached` sentinel to unwind infinite loops immediately, plus object/string/stdout payload bounds so snapshots stay lightweight.
 * - Preserves stable `heapId` values (`h1`, `h2`, ...) across steps for live objects so dragged heap cards retain their canvas coordinates and `computeStepDiffs` detects exact cell mutations.
 *
 * Ownership & Boundaries:
 * - Pure Python source constant imported by `client/src/runtime/pythonWorker.ts` (Pyodide Web Worker) and verified directly against real Python 3 in Vitest CI.
 *
 * Concurrency & Performance:
 * - All snapshots are captured in-memory in a single isolated execution pass; runaway non-Python loops are still externally bounded by `BrowserPythonRunner` (`worker.terminate()`).
 *
 * Non-Goals / Anti-Patterns:
 * - Never executes untrusted student code on the Node.js server.
 * - Never leaks hidden test cases or unrevealed solutions (caller passes only learner code & visible inputs).
 */

export const PYTHON_TRACER_DEFINITIONS = `
import builtins
import io
import json
import sys
import types

_ICT_MAX_COLLECTION_ITEMS = 40
_ICT_MAX_STR_LEN = 120
_ICT_MAX_HEAP_OBJECTS = 40
_ICT_MAX_STDOUT_CHARS = 8000
_ICT_MAX_DEPTH = 4

class _IctStepLimitReached(BaseException):
    pass

def _ict_trunc_str(s, limit=_ICT_MAX_STR_LEN):
    if len(s) <= limit:
        return s
    return s[:limit - 1] + '…'

def _ict_safe_repr(val):
    try:
        r = repr(val)
    except Exception:
        r = f"<{type(val).__name__}>"
    return _ict_trunc_str(r)

def _ict_is_primitive_or_null(val):
    return val is None or isinstance(val, (bool, int, float, str))

def _ict_is_matrix_candidate(obj, direct_local_ids):
    if not isinstance(obj, list):
        return False
    n_rows = len(obj)
    if n_rows < 1 or n_rows > 12:
        return False
    first = obj[0]
    if not isinstance(first, list):
        return False
    n_cols = len(first)
    if n_cols < 1 or n_cols > 12:
        return False
    seen_row_ids = set()
    for row in obj:
        if not isinstance(row, list) or len(row) != n_cols:
            return False
        rid = id(row)
        # If a row is aliased directly by a local variable or shared with another row,
        # serialize as regular list-of-refs so aliasing arrows remain truthful.
        if rid in direct_local_ids or rid in seen_row_ids:
            return False
        seen_row_ids.add(rid)
        for cell in row:
            if not _ict_is_primitive_or_null(cell):
                return False
    return True

def _ict_trace_code(student_code, stdin_text='', setup_code='', call_expr='', max_steps=500):
    try:
        max_steps = int(max_steps)
    except Exception:
        max_steps = 500
    if max_steps < 1:
        max_steps = 1
    if max_steps > 2000:
        max_steps = 2000

    stdin_raw = '' if stdin_text is None else str(stdin_text)
    if stdin_raw == '':
        stdin_lines = []
    else:
        normalized_in = stdin_raw.replace('\\r\\n', '\\n').replace('\\r', '\\n')
        if normalized_in.endswith('\\n'):
            normalized_in = normalized_in[:-1]
        stdin_lines = normalized_in.split('\\n')

    setup_src = '' if setup_code is None else str(setup_code)
    call_src = '' if call_expr is None else str(call_expr).strip()

    try:
        compiled_student = compile(student_code, '<student_code>', 'exec')
    except SyntaxError as se:
        line_info = f" (line {se.lineno})" if se.lineno else ""
        return json.dumps({
            'ok': False,
            'language': 'python',
            'sourceCode': student_code,
            'setupCode': setup_src or None,
            'callExpr': call_src or None,
            'stdinLines': stdin_lines,
            'steps': [],
            'truncated': False,
            'maxSteps': max_steps,
            'totalEventsSeen': 0,
            'error': f"SyntaxError{line_info}: {se.msg}",
        })

    compiled_setup = None
    if setup_src.strip():
        try:
            compiled_setup = compile(setup_src, '<setup_code>', 'exec')
        except SyntaxError as se:
            line_info = f" (line {se.lineno})" if se.lineno else ""
            return json.dumps({
                'ok': False,
                'language': 'python',
                'sourceCode': student_code,
                'setupCode': setup_src,
                'callExpr': call_src or None,
                'stdinLines': stdin_lines,
                'steps': [],
                'truncated': False,
                'maxSteps': max_steps,
                'totalEventsSeen': 0,
                'error': f"Setup SyntaxError{line_info}: {se.msg}",
            })

    compiled_call = None
    if call_src:
        try:
            compiled_call = compile(call_src, '<call_expr>', 'eval')
        except SyntaxError as se:
            line_info = f" (line {se.lineno})" if se.lineno else ""
            return json.dumps({
                'ok': False,
                'language': 'python',
                'sourceCode': student_code,
                'setupCode': setup_src or None,
                'callExpr': call_src,
                'stdinLines': stdin_lines,
                'steps': [],
                'truncated': False,
                'maxSteps': max_steps,
                'totalEventsSeen': 0,
                'error': f"Call Expression SyntaxError{line_info}: {se.msg}",
            })

    # Stable heap ID mapping across the entire run so dragged heap cards keep their positions
    obj_id_to_heap_id = {}
    kept_refs = []
    heap_counter = [0]

    def get_heap_id(obj):
        oid = id(obj)
        existing = obj_id_to_heap_id.get(oid)
        if existing is not None:
            return existing
        heap_counter[0] += 1
        hid = f"h{heap_counter[0]}"
        obj_id_to_heap_id[oid] = hid
        if len(kept_refs) < 256:
            kept_refs.append(obj)
        return hid

    def serialize_value(val, heap, direct_local_ids, depth=0):
        if val is None:
            return {'kind': 'null', 'typeName': 'NoneType', 'repr': 'None'}
        if isinstance(val, bool):
            return {
                'kind': 'primitive',
                'typeName': 'bool',
                'repr': 'True' if val else 'False',
                'boolValue': val,
            }
        if isinstance(val, int):
            return {
                'kind': 'primitive',
                'typeName': 'int',
                'repr': _ict_trunc_str(str(val)),
                'numValue': val if -9007199254740991 <= val <= 9007199254740991 else None,
            }
        if isinstance(val, float):
            return {
                'kind': 'primitive',
                'typeName': 'float',
                'repr': _ict_trunc_str(repr(val)),
            }
        if isinstance(val, str):
            return {
                'kind': 'primitive',
                'typeName': 'str',
                'repr': _ict_safe_repr(val),
            }

        if depth >= _ICT_MAX_DEPTH or len(heap) >= _ICT_MAX_HEAP_OBJECTS:
            return {
                'kind': 'primitive',
                'typeName': type(val).__name__,
                'repr': _ict_safe_repr(val),
            }

        hid = get_heap_id(val)
        if hid in heap:
            return {'kind': 'ref', 'heapId': hid}

        if isinstance(val, (types.FunctionType, types.MethodType)):
            heap[hid] = {
                'id': hid,
                'kind': 'function',
                'typeName': 'function',
                'name': getattr(val, '__name__', 'fn'),
                'qualname': getattr(val, '__qualname__', None),
            }
            return {'kind': 'ref', 'heapId': hid}

        if isinstance(val, list):
            if _ict_is_matrix_candidate(val, direct_local_ids):
                rows_ser = []
                for row in val:
                    rows_ser.append([
                        serialize_value(cell, heap, direct_local_ids, depth + 1)
                        for cell in row
                    ])
                heap[hid] = {
                    'id': hid,
                    'kind': 'matrix',
                    'typeName': 'list[list]',
                    'rows': rows_ser,
                }
                return {'kind': 'ref', 'heapId': hid}

            # Insert placeholder first for cycle safety
            entry = {
                'id': hid,
                'kind': 'list',
                'typeName': 'list',
                'items': [],
                'truncated': len(val) > _ICT_MAX_COLLECTION_ITEMS,
            }
            heap[hid] = entry
            for item in val[:_ICT_MAX_COLLECTION_ITEMS]:
                entry['items'].append(serialize_value(item, heap, direct_local_ids, depth + 1))
            return {'kind': 'ref', 'heapId': hid}

        if isinstance(val, tuple):
            entry = {
                'id': hid,
                'kind': 'tuple',
                'typeName': 'tuple',
                'items': [],
                'truncated': len(val) > _ICT_MAX_COLLECTION_ITEMS,
            }
            heap[hid] = entry
            for item in val[:_ICT_MAX_COLLECTION_ITEMS]:
                entry['items'].append(serialize_value(item, heap, direct_local_ids, depth + 1))
            return {'kind': 'ref', 'heapId': hid}

        if isinstance(val, set):
            items_list = list(val)
            try:
                items_list.sort(key=lambda x: repr(x))
            except Exception:
                pass
            entry = {
                'id': hid,
                'kind': 'set',
                'typeName': 'set',
                'items': [],
                'truncated': len(items_list) > _ICT_MAX_COLLECTION_ITEMS,
            }
            heap[hid] = entry
            for item in items_list[:_ICT_MAX_COLLECTION_ITEMS]:
                entry['items'].append(serialize_value(item, heap, direct_local_ids, depth + 1))
            return {'kind': 'ref', 'heapId': hid}

        if isinstance(val, dict):
            entry = {
                'id': hid,
                'kind': 'dict',
                'typeName': 'dict',
                'entries': [],
                'truncated': len(val) > _ICT_MAX_COLLECTION_ITEMS,
            }
            heap[hid] = entry
            for idx, (k, v) in enumerate(val.items()):
                if idx >= _ICT_MAX_COLLECTION_ITEMS:
                    break
                entry['entries'].append({
                    'key': serialize_value(k, heap, direct_local_ids, depth + 1),
                    'value': serialize_value(v, heap, direct_local_ids, depth + 1),
                })
            return {'kind': 'ref', 'heapId': hid}

        if hasattr(val, '__dict__') and not isinstance(val, type):
            attrs = getattr(val, '__dict__', {})
            entry = {
                'id': hid,
                'kind': 'object',
                'typeName': type(val).__name__,
                'fields': [],
                'truncated': len(attrs) > _ICT_MAX_COLLECTION_ITEMS,
            }
            heap[hid] = entry
            for idx, (k, v) in enumerate(attrs.items()):
                if idx >= _ICT_MAX_COLLECTION_ITEMS:
                    break
                if str(k).startswith('__') and str(k).endswith('__'):
                    continue
                entry['fields'].append({
                    'name': str(k),
                    'value': serialize_value(v, heap, direct_local_ids, depth + 1),
                })
            return {'kind': 'ref', 'heapId': hid}

        return {
            'kind': 'primitive',
            'typeName': type(val).__name__,
            'repr': _ict_safe_repr(val),
        }

    def is_visible_binding(name, val):
        if name.startswith('__') and name.endswith('__'):
            return False
        if name.startswith('_ict_'):
            return False
        if isinstance(val, types.ModuleType):
            return False
        return True

    def collect_frames_and_heap(py_frame, global_ns, return_val_sentinel, return_val):
        # Collect stack of user frames from outermost to innermost
        raw_frames = []
        cur = py_frame
        while cur is not None:
            if cur.f_code.co_filename == '<student_code>':
                raw_frames.append(cur)
            cur = cur.f_back
        raw_frames.reverse()

        # Gather direct local object IDs for truthful matrix-aliasing detection
        direct_local_ids = set()
        for k, v in global_ns.items():
            if is_visible_binding(k, v):
                direct_local_ids.add(id(v))
        for rf in raw_frames:
            for k, v in rf.f_locals.items():
                if is_visible_binding(k, v):
                    direct_local_ids.add(id(v))

        heap = {}
        frames_out = []

        # Always include Global frame first
        has_module_frame = any(rf.f_code.co_name == '<module>' for rf in raw_frames)
        if not has_module_frame:
            g_locals = []
            for k, v in global_ns.items():
                if is_visible_binding(k, v):
                    g_locals.append({
                        'name': k,
                        'value': serialize_value(v, heap, direct_local_ids, 0),
                    })
            frames_out.append({
                'frameId': 'global',
                'name': 'Global frame',
                'isGlobal': True,
                'line': 0,
                'locals': g_locals,
            })

        # Track frame IDs cleanly by Python frame object id
        for idx, rf in enumerate(raw_frames):
            is_mod = rf.f_code.co_name == '<module>'
            fid = 'global' if is_mod else f"f{id(rf)}"
            locals_list = []
            source_dict = global_ns if is_mod else rf.f_locals
            for k, v in source_dict.items():
                if is_visible_binding(k, v):
                    locals_list.append({
                        'name': k,
                        'value': serialize_value(v, heap, direct_local_ids, 0),
                    })
            frame_obj = {
                'frameId': fid,
                'name': 'Global frame' if is_mod else rf.f_code.co_name,
                'isGlobal': is_mod,
                'line': rf.f_lineno,
                'locals': locals_list,
            }
            if return_val_sentinel and idx == len(raw_frames) - 1 and not is_mod:
                frame_obj['returnValue'] = serialize_value(return_val, heap, direct_local_ids, 0)
            frames_out.append(frame_obj)

        return frames_out, heap

    steps = []
    truncated = [False]
    total_events = [0]
    last_line = [None]
    prev_stdout_len = [0]
    stdin_state = {'consumed': 0, 'just_consumed': None}
    last_exc_id = [None]
    runtime_error = [None]

    stdout_buf = io.StringIO()
    stdin_buf = io.StringIO(stdin_raw)

    def _ict_traced_input(prompt=''):
        idx = stdin_state['consumed']
        if idx >= len(stdin_lines):
            raise EOFError(
                'EOF when reading a line (your program called input() more times than the provided input lines)'
            )
        val = stdin_lines[idx]
        stdin_state['consumed'] = idx + 1
        stdin_state['just_consumed'] = idx
        return val

    tc_builtins = dict(builtins.__dict__)
    tc_builtins['input'] = _ict_traced_input
    tc_ns = {'__builtins__': tc_builtins}

    def append_step(event_kind, line_num, prev_line_num, py_frame, note=None, exc_info=None, has_ret=False, ret_val=None):
        total_events[0] += 1
        if len(steps) >= max_steps:
            truncated[0] = True
            sys.settrace(None)
            raise _IctStepLimitReached()

        cur_stdout = stdout_buf.getvalue()[:_ICT_MAX_STDOUT_CHARS]
        delta = cur_stdout[prev_stdout_len[0]:]
        prev_stdout_len[0] = len(cur_stdout)

        just_idx = stdin_state['just_consumed']
        stdin_state['just_consumed'] = None

        frames_out, heap_out = collect_frames_and_heap(py_frame, tc_ns, has_ret, ret_val)
        step_obj = {
            'index': len(steps),
            'event': event_kind,
            'line': line_num,
            'prevLine': prev_line_num,
            'frames': frames_out,
            'heap': heap_out,
            'stdout': cur_stdout,
            'stdoutDelta': delta,
            'stdinConsumed': stdin_state['consumed'],
            'stdinJustConsumedIndex': just_idx,
        }
        if note:
            step_obj['note'] = note
        if exc_info:
            step_obj['exception'] = exc_info
        steps.append(step_obj)

    def trace_fn(frame, event, arg):
        fname = frame.f_code.co_filename
        if fname == '<call_expr>':
            # Keep tracing inside call_expr so calls into <student_code> are traced
            return trace_fn
        if fname != '<student_code>':
            return None

        co_name = frame.f_code.co_name
        lineno = frame.f_lineno

        if event == 'call':
            if co_name != '<module>':
                append_step(
                    'call',
                    lineno,
                    last_line[0],
                    frame,
                    note=f"Called {co_name}()",
                )
            return trace_fn

        if event == 'line':
            append_step('step', lineno, last_line[0], frame)
            last_line[0] = lineno
            return trace_fn

        if event == 'return':
            if co_name == '<module>':
                # Only emit final module return step when not immediately followed by call_expr
                if compiled_call is None:
                    append_step(
                        'return',
                        0,
                        last_line[0],
                        frame,
                        note='Program finished',
                    )
            else:
                append_step(
                    'return',
                    lineno,
                    last_line[0],
                    frame,
                    note=f"{co_name}() returned {_ict_safe_repr(arg)}",
                    has_ret=True,
                    ret_val=arg,
                )
                last_line[0] = lineno
            return trace_fn

        if event == 'exception':
            exc_type, exc_val, _ = arg
            if isinstance(exc_val, _IctStepLimitReached):
                return None
            eid = id(exc_val)
            if last_exc_id[0] != eid:
                last_exc_id[0] = eid
                append_step(
                    'exception',
                    lineno,
                    last_line[0],
                    frame,
                    note=f"{exc_type.__name__}: {exc_val}",
                    exc_info={
                        'type': exc_type.__name__,
                        'message': _ict_trunc_str(str(exc_val), 240),
                        'line': lineno,
                    },
                )
            return trace_fn

        return trace_fn

    prev_stdout = sys.stdout
    prev_stdin = sys.stdin
    prev_input = builtins.input
    prev_trace = sys.gettrace()

    try:
        sys.stdin = stdin_buf
        builtins.input = _ict_traced_input

        if compiled_setup is not None:
            # Isolate setup prints from student stdout
            sys.stdout = io.StringIO()
            exec(compiled_setup, tc_ns)
            sys.stdout = stdout_buf
            append_step(
                'setup',
                0,
                None,
                None,
                note='Pre-defined globals initialized',
            )

        sys.stdout = stdout_buf
        sys.settrace(trace_fn)
        exec(compiled_student, tc_ns)

        if compiled_call is not None:
            call_result = eval(compiled_call, tc_ns)
            sys.settrace(None)
            # Capture a clean final summary step showing the call return value
            if len(steps) < max_steps:
                append_step(
                    'return',
                    0,
                    last_line[0],
                    None,
                    note=f"{call_src} → {_ict_safe_repr(call_result)}",
                )
    except _IctStepLimitReached:
        truncated[0] = True
    except Exception as exc:
        runtime_error[0] = f"{type(exc).__name__}: {exc}"
    finally:
        sys.settrace(prev_trace)
        sys.stdout = prev_stdout
        sys.stdin = prev_stdin
        builtins.input = prev_input

    return json.dumps({
        'ok': runtime_error[0] is None,
        'language': 'python',
        'sourceCode': student_code,
        'setupCode': setup_src or None,
        'callExpr': call_src or None,
        'stdinLines': stdin_lines,
        'steps': steps,
        'truncated': truncated[0],
        'maxSteps': max_steps,
        'totalEventsSeen': total_events[0],
        'error': runtime_error[0],
    })
`;

export const PYTHON_WORKER_TRACER_SCRIPT = `${PYTHON_TRACER_DEFINITIONS}
_ict_trace_code(_ict_code, _ict_stdin, _ict_setup_code, _ict_call_expr, _ict_max_steps)
`;
