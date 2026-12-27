#!/usr/bin/env python3
"""Scient compute bridge for one Jupyter kernel.

The bridge speaks a length-prefixed JSON protocol on stdout and reserves stderr
for bounded diagnostics.  By default it launches ``ipykernel`` in the
interpreter running the bridge; otherwise it starts the exact kernel command the
host sends.  Global kernelspec selection never decides what runs user code.

Two invariants shape almost everything below.

The first is that the protocol stream must never be corrupted.  A kernel is a
child process, and anything it -- or a ``subprocess.run`` a user's cell makes,
or a C extension's ``printf`` -- writes straight to file descriptor 1 would land
in the middle of a frame and desynchronize the transport permanently.  So the
bridge moves the protocol off fd 1 before it does anything else and points the
original descriptor at ``/dev/null``.

The second is that a message the kernel already produced can never be refused.
The bridge queues frames without a hard cap and flushes on a high-water mark,
so back-pressure slows the producer instead of dropping a user's output.
"""

from __future__ import annotations

import asyncio
import ast
import base64
import contextlib
import hashlib
import json
import linecache
import os
import queue
import re
import signal
import struct
import subprocess
import sys
import threading
import time
from typing import Any, Awaitable, BinaryIO, Callable, Optional, TextIO

PROTOCOL_VERSION = 1
FRAME_HEADER = struct.Struct(">I")

MAX_FRAME = 16 * 1024 * 1024
MAX_CODE = 1024 * 1024
MAX_WRITE_RECORD_PATHS = 256
MAX_READ_RECORD_PATHS = 1024
MAX_WRITE_RECORD_PATH = 4096
WRITE_RECORD_TIMEOUT = 2.0
MAX_STREAM_TEXT = 256 * 1024
MAX_TRACEBACK_LINES = 200
MAX_TRACEBACK_LINE = 4096
MAX_ERROR_NAME = 256
MAX_ERROR_VALUE = 16 * 1024
MAX_INLINE_REPRESENTATION = 1024 * 1024
MAX_REPRESENTATION_METADATA = 256 * 1024
MAX_REPRESENTATION_BUNDLE = 8 * 1024 * 1024
MAX_REPRESENTATIONS = 32
MAX_DETAIL = 4096
MAX_DIAGNOSTIC = 1024

# Flush once this much is pending rather than refusing a frame.  Together with
# ``MAX_FRAME`` this bounds queued memory: at most the high-water mark plus the
# one frame that crossed it.
OUTBOUND_HIGH_WATER_BYTES = 8 * 1024 * 1024
OUTBOUND_HIGH_WATER_FRAMES = 256

# How many iopub messages one drain pass takes before yielding, so a chatty cell
# cannot starve the flush and liveness checks that share this loop.
MAX_IOPUB_BATCH = 256

STARTUP_TIMEOUT = 30
SHUTDOWN_TIMEOUT = 5
IDLE_POLL_INTERVAL = 0.02
# A quiet idle kernel is checked less and less often, up to this, instead of 50 times a second.
IDLE_POLL_MAX_INTERVAL = 0.25
QUICK_REPLY_WINDOW = 0.02
QUICK_REPLY_POLL_INTERVAL = 0.002
LIVENESS_INTERVAL = 1.0
INTERRUPT_BUSY_TIMEOUT = 2.0
INTERRUPT_SETTLE_TIMEOUT = 2.0
INSPECTION_TIMEOUT = 5.0
TABLE_TIMEOUT = 30.0

MAX_VARIABLES = 200
MAX_VARIABLE_NAME = 256
MAX_VARIABLE_TYPE = 256
MAX_VARIABLE_TEXT = 4096
MAX_SAFE_JSON_INTEGER = 9_007_199_254_740_991
MAX_SOURCE_PATH = 4096
MAX_SOURCE_NAME = 256
MAX_SOURCE_HASH = 256

# Kernels name an interrupt as the error, or (IJulia) wrap it and lead the value with its name.
INTERRUPT_ERROR_NAMES = ("KeyboardInterrupt", "InterruptException")

SERVER_MESSAGE_TYPES = {
    "hello",
    "start-kernel",
    "execute",
    "interrupt",
    "inspect-variables",
    "inspect-table",
    "restart",
    "shutdown",
}
REQUEST_ID_TYPES = {"execute", "interrupt", "inspect-variables", "inspect-table"}

# Registered by type name: pandas is never imported just to start a session.
# Keep this in the selected kernel (not the transport) so it also survives restart.
# No user namespace entries, global pandas settings, HTML, or package installation.
PYTHON_RICH_DISPLAY_SETUP = r"""
from IPython import get_ipython
from IPython.core.formatters import JSONFormatter
import datetime
import decimal
import json
import linecache
import math
import os
import sys

# Packages Scient added for this Python come after the person's own. Each addition is one folder,
# published whole, so before each cell any new one is appended in the order it was added.
_scient_libraries = os.environ.get("SCIENT_PYTHON_LIBRARIES")
if _scient_libraries:
    def _scient_add_libraries(*_args):
        try:
            names = sorted(os.listdir(_scient_libraries))
        except OSError:
            return
        added = False
        for name in names:
            path = os.path.join(_scient_libraries, name)
            if not name.startswith(".") and path not in sys.path and os.path.isdir(path):
                sys.path.append(path)
                added = True
        if added:
            __import__("importlib").invalidate_caches()

    _scient_add_libraries()
    get_ipython().events.register("pre_run_cell", _scient_add_libraries)

def table_preview(frame):
    try:
        import pandas as pd
        if frame.columns.nlevels != 1 or frame.index.nlevels != 1:
            return None
        names = list(frame.columns[:20])
        if any(type(name) is not str or not name or len(name) > 256 for name in names) or len(set(names)) != len(names):
            return None
        index_name = "index"
        while index_name in names:
            index_name = "_" + index_name
        columns = [index_name] + names
        clipped = len(frame) > 100 or len(frame.columns) > 20
        def scalar(value):
            nonlocal clipped
            if type(value) is str:
                if len(value) > 256:
                    clipped = True
                    return value[:256] + "…"
                return value
            if value is None or type(value) is bool:
                return value
            if type(value) is int:
                return value if abs(value) <= 9007199254740991 else str(value)[:256]
            if type(value) is float:
                return value if math.isfinite(value) else None
            if type(value).__module__.startswith("numpy") and type(value).__name__ not in {"ndarray", "object_"}:
                return scalar(value.item())
            if value is pd.NaT or value is pd.NA:
                return None
            if isinstance(value, (datetime.date, datetime.time)):
                return value.isoformat()
            if isinstance(value, datetime.timedelta):
                return value.isoformat() if isinstance(value, pd.Timedelta) else str(value)
            if isinstance(value, (decimal.Decimal, pd.Period)):
                return scalar(str(value))
            clipped = True
            return "[" + type(value).__name__[:80] + "]"
        rows = [
            dict(zip(columns, (scalar(value) for value in row)))
            for row in frame.iloc[:100, :20].itertuples(index=True, name=None)
        ]
        result = {"schema": {"fields": [{"name": name} for name in columns]}, "data": rows,
                  "scientPreview": {"truncated": clipped}}
        # The fallback text remains available when even a bounded preview is too large.
        return result if len(json.dumps(result, ensure_ascii=False).encode("utf-8")) <= 512 * 1024 else None
    except Exception:
        return None

formatter = JSONFormatter(parent=get_ipython().display_formatter, print_method="_scient_table_preview_")
formatter.for_type_by_name("pandas.core.frame", "DataFrame", table_preview)
formatter.for_type_by_name("pandas", "DataFrame", table_preview)
get_ipython().display_formatter.formatters["application/vnd.dataresource+json"] = formatter

# Jupyter carries request metadata separately from the submitted source.  Use
# that native channel to give Python the same filename/line context as a file
# execution without wrapping, rewriting, or replacing the submitted bytes.
_scient_shell = get_ipython()
_scient_filename = None
_scient_saved_file = False
_scient_previous_file_present = False
_scient_previous_file = None
_scient_added_sys_path = None
_scient_original_cache = _scient_shell.compile.cache
_scient_source_cache = {}
_scient_source_cache_bytes = 0
_scient_compilation = 0

def _scient_restore_source_context():
    global _scient_filename, _scient_saved_file
    global _scient_previous_file_present, _scient_previous_file, _scient_added_sys_path
    if _scient_saved_file:
        if _scient_previous_file_present:
            _scient_shell.user_ns["__file__"] = _scient_previous_file
        else:
            _scient_shell.user_ns.pop("__file__", None)
        if _scient_added_sys_path is not None:
            try:
                sys.path.remove(_scient_added_sys_path)
            except ValueError:
                pass
    _scient_filename = None
    _scient_saved_file = False
    _scient_previous_file_present = False
    _scient_previous_file = None
    _scient_added_sys_path = None

def _scient_pre_run(info):
    global _scient_filename, _scient_saved_file
    global _scient_previous_file_present, _scient_previous_file, _scient_added_sys_path
    _scient_restore_source_context()
    # IPython 9 carries execute-request metadata on ExecutionInfo.  IPython 8,
    # which is still selected by supported Python 3.10 runtimes, keeps the same
    # metadata only on ZMQInteractiveShell's current parent message.
    metadata = getattr(info, "cell_meta", None)
    if not isinstance(metadata, dict):
        parent = getattr(_scient_shell, "parent_header", None)
        metadata = parent.get("metadata") if isinstance(parent, dict) else None
    if not isinstance(metadata, dict):
        metadata = {}
    context = metadata.get("scient")
    if not isinstance(context, dict):
        return
    raw_path = context.get("filePath")
    raw_filename = context.get("tracebackFilename")
    if (
        (not isinstance(raw_path, str) or not raw_path)
        and (not isinstance(raw_filename, str) or not raw_filename)
    ):
        return
    if isinstance(raw_filename, str) and raw_filename.startswith("<") and raw_filename.endswith(">"):
        _scient_filename = raw_filename
    else:
        _scient_filename = os.path.abspath(raw_filename or raw_path)
    _scient_saved_file = context.get("kind") == "file" and context.get("saved") is True
    if _scient_saved_file:
        _scient_previous_file_present = "__file__" in _scient_shell.user_ns
        _scient_previous_file = _scient_shell.user_ns.get("__file__")
        _scient_shell.user_ns["__file__"] = raw_path
        parent = os.path.dirname(raw_path)
        if parent and parent not in sys.path:
            sys.path.insert(0, parent)
            _scient_added_sys_path = parent

def _scient_cache(transformed_code, number=0, raw_code=None):
    global _scient_source_cache_bytes, _scient_compilation
    if _scient_filename is None:
        return _scient_original_cache(transformed_code, number, raw_code)
    # Compiled code keeps the submitted snippet's relative line numbers.  The
    # adapter owns the one document-range offset; padding linecache here would
    # make source excerpts blank or visually double-shifted.
    _scient_compilation += 1
    filename = _scient_filename[:-1] + ":" + str(_scient_compilation) + ">"
    lines = transformed_code.splitlines(keepends=True)
    size = len(transformed_code.encode("utf-8"))
    linecache.cache[filename] = (
        size, None, lines, filename
    )
    _scient_source_cache[filename] = size
    _scient_source_cache_bytes += size
    while len(_scient_source_cache) > 256 or _scient_source_cache_bytes > 8 * 1024 * 1024:
        oldest = next(iter(_scient_source_cache))
        _scient_source_cache_bytes -= _scient_source_cache.pop(oldest)
        linecache.cache.pop(oldest, None)
    return filename

_scient_shell.compile.cache = _scient_cache
_scient_shell.events.register("pre_run_cell", _scient_pre_run)
_scient_shell.events.register("post_run_cell", lambda _result: _scient_restore_source_context())

# Inline figures also carry a PDF, so a shown figure can be saved as vector graphics.
_scient_shell.config.InlineBackend.figure_formats = {"png", "pdf"}

# Note which figure and table files each cell writes, at any depth and through any library. The
# paths are extra candidates for the server, which still watches the project: writes through an
# already-open handle or a dir_fd are not seen here. Project files opened for reading are noted
# too, with their size and modification time when opened, so a result can name its inputs; reads by
# native code that bypasses Python's open are not seen. The hook never raises.
def _scient_install_write_recorder():
    import hashlib
    import types
    from importlib.util import source_from_cache
    if not hasattr(sys, "addaudithook"):
        return
    import glob
    import stat as stat_mode
    import tempfile
    import threading

    extensions = frozenset({
        ".png", ".svg", ".gif", ".jpg", ".jpeg", ".webp", ".pdf", ".mp4", ".webm",
        ".csv", ".tsv", ".parquet", ".xlsx",
    })
    write_flags = os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_TRUNC
    destination_events = frozenset({"os.rename", "shutil.copyfile", "os.link"})
    project_root = os.path.normcase(os.path.realpath(os.getcwd()))
    project = os.path.join(project_root, "")
    relevant_events = destination_events | {
        "open", "os.remove", "os.truncate", "os.listdir", "os.scandir", "glob.glob", "glob.glob/2",
    }
    result_root = os.environ.get("SCIENT_RESULTS_DIR")
    result_folder = (
        os.path.join(os.path.normcase(os.path.realpath(result_root)), "") if result_root else None
    )
    guard = threading.local()
    interpreter_folders = {
        os.path.join(os.path.normcase(os.path.realpath(prefix)), "")
        for prefix in (sys.prefix, sys.base_prefix, sys.exec_prefix, sys.base_exec_prefix)
        if prefix
    }
    interpreter_folders = tuple(folder for folder in interpreter_folders if not project.startswith(folder))
    home = os.path.normcase(os.path.expanduser("~"))
    outside_noise = [
        tempfile.gettempdir(),
        *(os.path.join(home, folder) for folder in (
            ".cache", ".config", ".matplotlib", ".fontconfig", "Library/Caches",
            "Library/Fonts", "Library/Preferences",
        )),
        *(os.environ.get(name) for name in (
            "TMPDIR", "TEMP", "TMP", "MPLCONFIGDIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME",
            "SystemRoot", "ProgramFiles", "ProgramFiles(x86)",
        )),
    ]
    if os.name != "nt":
        outside_noise.extend(("/System", "/usr", "/Library", "/etc"))
    noise_folders = tuple(
        os.path.join(os.path.normcase(os.path.realpath(path)), "")
        for path in outside_noise if path
    )
    data_extensions = frozenset({
        ".arrow", ".csv", ".dta", ".duckdb", ".feather", ".geojson", ".gpkg",
        ".h5", ".hdf", ".hdf5", ".json", ".jsonl", ".mat", ".ndjson", ".npy",
        ".npz", ".parquet", ".rda", ".rdata", ".rds", ".sas7bdat", ".sav",
        ".shp", ".sqlite", ".sqlite3", ".tsv", ".xls", ".xlsx",
    })

    import_modules = frozenset({
        "importlib._bootstrap", "importlib._bootstrap_external",
        "_frozen_importlib", "_frozen_importlib_external",
        "importlib.metadata", "importlib_metadata", "pkg_resources",
    })
    tooling_modules = ("importlib.metadata.", "importlib_metadata.", "pkg_resources.",
                       "IPython.", "ipykernel.")

    def empty_record():
        return {
            "cells": [], "paths": {}, "reads": {}, "outside": {}, "directories": {},
            "writes": set(), "input_writes": set(), "venv_dirs": {},
            "reads_truncated": False, "writes_truncated": False, "invalid": False,
        }

    record = empty_record()

    def ignored(path):
        return (
            any(part in {".git", "__pycache__"} for part in path.split(os.sep))
            or (result_folder is not None and os.path.normcase(path).startswith(result_folder))
        )

    def environment_path(path, identity, directory=False):
        for candidate in (os.path.normcase(path), identity):
            if any(candidate.startswith(prefix) or candidate == os.path.normpath(prefix)
                   for prefix in interpreter_folders):
                return True
            if any(part in {"site-packages", "dist-packages", "__pycache__"}
                   for part in candidate.split(os.sep)):
                return True
            folder = candidate if directory else os.path.dirname(candidate)
            venv_dirs = record["venv_dirs"]
            while folder != project_root and folder.startswith(project):
                is_venv = venv_dirs.get(folder)
                if is_venv is None:
                    is_venv = os.path.isfile(os.path.join(folder, "pyvenv.cfg"))
                    if len(venv_dirs) < 4096:
                        venv_dirs[folder] = is_venv
                if is_venv:
                    return True
                folder = os.path.dirname(folder)
        return False

    def outside_data_path(path, identity):
        if os.path.splitext(path.lower())[1] not in data_extensions:
            return None
        if any(candidate.startswith(noise)
               for candidate in (os.path.normcase(path), identity) for noise in noise_folders):
            return None
        name = os.path.relpath(path, home) if os.path.normcase(path).startswith(os.path.join(home, "")) else path
        return ("~/" + name.replace(os.sep, "/")) if name != path else path.replace(os.sep, "/")

    def note_read(path, identity):
        if identity in record["writes"] or ignored(identity) or environment_path(path, identity):
            return
        lexical = os.path.normcase(path)
        inside = lexical.startswith(project)
        outside_name = None if inside else outside_data_path(path, identity)
        if not inside and outside_name is None:
            return
        reads = record["reads"] if inside else record["outside"]
        key = lexical if inside else identity
        if key in reads:
            return
        try:
            status = os.stat(path)
        except OSError:
            return
        if not stat_mode.S_ISREG(status.st_mode):
            return
        if len(reads) >= (1024 if inside else 64):
            record["reads_truncated"] = True
        elif inside:
            reads[key] = [path, status.st_size, str(status.st_mtime_ns), str(status.st_ctime_ns)]
        else:
            reads[key] = outside_name

    def note_write(path, identity):
        # A file read before the run changed it stays an input; only later reads are the run's own.
        writes = record["writes"]
        if not ignored(identity):
            if identity in writes or len(writes) < 4096:
                writes.add(identity)
            else:
                record["writes_truncated"] = True
            if result_folder is not None and (os.path.normcase(path).startswith(project) or identity.startswith(project)):
                input_writes = record["input_writes"]
                for candidate in {path, identity}:
                    if candidate in input_writes or len(input_writes) < 1024:
                        input_writes.add(candidate)
                    else:
                        record["writes_truncated"] = True
        paths = record["paths"]
        if os.path.splitext(path)[1].lower() in extensions and len(paths) < 256:
            paths[path] = None

    def paths_for(path):
        if isinstance(path, int):
            # Subprocesses wrap their pipes with open(fd); pipes are not file inputs.
            status = os.fstat(path)
            if stat_mode.S_ISREG(status.st_mode) or stat_mode.S_ISDIR(status.st_mode):
                record["reads_truncated"] = True
            return None
        path = os.path.abspath(os.fsdecode(os.fspath(path)))
        real = os.path.realpath(path)
        return path, os.path.normcase(real)

    placement_directories = frozenset({"assets", "results", ".scient"})

    def user_root_listing(frame):
        # glob and pathlib are user-facing listing APIs; the first caller is the source.
        while (frame.f_globals.get("__name__") or "").split(".")[0] in {"glob", "pathlib", "os"}:
            frame = frame.f_back
            if frame is None:
                return False
        filename = frame.f_code.co_filename
        if filename.startswith("<scient-compute-source:"):
            return True
        path = os.path.normcase(filename)
        return path.startswith(project) and not environment_path(path, os.path.realpath(path))

    def note_directory(path, caller):
        target = paths_for("." if path is None else path)
        if target is None:
            return
        path, identity = target
        lexical = os.path.normcase(path)
        if (ignored(identity) or environment_path(path, identity, directory=True)
                or (lexical != project_root and not lexical.startswith(project))):
            return
        if lexical == project_root and not user_root_listing(caller):
            return
        relative = os.path.relpath(lexical, project_root)
        if any(part in placement_directories for part in relative.split(os.sep)):
            return
        directories = record["directories"]
        if lexical in directories:
            return
        if len(directories) >= 128:
            record["reads_truncated"] = True
            return
        try:
            with os.scandir(path) as entries:
                names = []
                for entry in entries:
                    if entry.name in {".git", "__pycache__"} or entry.name in placement_directories:
                        continue
                    if len(names) >= 512:
                        record["reads_truncated"] = True
                        return
                    names.append(entry.name)
            listing = json.dumps(sorted(names), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        except (OSError, UnicodeError):
            record["reads_truncated"] = True
            return
        directories[lexical] = [path, hashlib.sha256(listing).hexdigest()]

    def glob_directory(pattern, root_dir, caller):
        pattern = os.fsdecode(pattern)
        if not glob.has_magic(pattern):
            return
        if root_dir:
            pattern = os.path.join(os.fsdecode(root_dir), pattern)
        directory = os.path.dirname(pattern)
        while glob.has_magic(directory):
            directory = os.path.dirname(directory)
        note_directory(directory or ".", caller)

    def hook(event, args):
        if not record["cells"] or getattr(guard, "active", False):
            return
        if event not in relevant_events:
            return
        try:
            guard.active = True
            if event == "open":
                target = paths_for(args[0])
                if target is None:
                    return
                mode, flags = args[1], args[2]
                writes = (isinstance(flags, int) and flags & write_flags) or (
                    isinstance(mode, str) and any(c in mode for c in "wax+")
                )
                if writes:
                    updates = (isinstance(mode, str) and "r" in mode and "+" in mode) or (
                        isinstance(flags, int)
                        and flags & (os.O_WRONLY | os.O_RDWR) == os.O_RDWR
                        and not flags & os.O_TRUNC
                    )
                    if updates:
                        note_read(*target)
                    note_write(*target)
                else:
                    path, identity = target
                    if (identity.startswith(project) and "__pycache__" in path.split(os.sep)
                            and path.endswith(".pyc")
                            and sys._getframe(1).f_globals.get("__name__") in import_modules):
                        # A warm import opens the cache; keep its portable source as evidence.
                        source = source_from_cache(path)
                        target = paths_for(source)
                    note_read(*target)
            elif event in destination_events or event in {"os.remove", "os.truncate"}:
                positions = (0, 1) if event == "os.rename" else (1,) if event in destination_events else (0,)
                for position in positions:
                    target = paths_for(args[position])
                    if target is not None:
                        note_write(*target)
            elif event in {"os.listdir", "os.scandir"}:
                # Module and entry-point lookup can scan every sys.path entry, including cwd.
                caller = sys._getframe(1)
                module_name = caller.f_globals.get("__name__") or ""
                if module_name not in import_modules and not module_name.startswith(tooling_modules):
                    note_directory(args[0], caller)
            elif event == "glob.glob/2":
                if args[3] is None:
                    glob_directory(args[0], args[2], sys._getframe(1))
                else:
                    record["reads_truncated"] = True
            elif sys.version_info < (3, 10):
                # Newer CPython also raises glob.glob/2 with the complete path context.
                glob_directory(args[0], None, sys._getframe(1))
        except Exception:
            pass
        finally:
            guard.active = False

    def pre_run(info):
        record["cells"].append(info)

    # post_run_cell carries the ExecutionResult whose info pre_run_cell received. With no cell
    # open nothing was recorded, as after the startup line that installed this recorder.
    def post_run(result):
        cells = record["cells"]
        if not cells:
            return
        info = getattr(result, "info", None)
        for depth in range(len(cells) - 1, -1, -1):
            if cells[depth] is info:
                if depth != len(cells) - 1:
                    record["invalid"] = True
                del cells[depth:]
                return
        raw_cell = getattr(info, "raw_cell", None)
        # IPython skips pre_run_cell for a blank cell but still sends post_run_cell.
        if info is None or (raw_cell and not (isinstance(raw_cell, str) and raw_cell.isspace())):
            record["invalid"] = True

    # Read between cells, so a cell still open means its lifecycle was lost.
    def take():
        invalid = record["invalid"] or bool(record["cells"])
        taken = json.dumps(
            None
            if invalid
            else {
                "paths": list(record["paths"]),
                "reads": list(record["reads"].values()),
                "readsOutsideProject": len(record["outside"]),
                "outsideDataPaths": sorted(record["outside"].values()),
                "directoryReads": list(record["directories"].values()),
                **({"inputWrites": sorted(record["input_writes"])} if record["input_writes"] else {}),
                "readsTruncated": record["reads_truncated"] or record["writes_truncated"],
            }
        )
        record.update(empty_record())
        return taken

    module = types.ModuleType("_scient_compute_writes")
    module.take = take
    sys.modules["_scient_compute_writes"] = module
    sys.addaudithook(hook)
    _scient_shell.events.register("pre_run_cell", pre_run)
    _scient_shell.events.register("post_run_cell", post_run)

try:
    _scient_install_write_recorder()
except Exception:
    pass
"""

# Read after each Python cell; the module is absent when the recorder could not be installed.
WRITE_RECORD_EXPRESSION = '__import__("sys").modules["_scient_compute_writes"].take()'
PACKAGE_EVIDENCE_LIMIT = 4000
PACKAGE_EVIDENCE_EXPRESSION = (
    '__import__("json").dumps([(metadata.get("Name"), metadata.get("Version")) '
    'for metadata in (distribution.metadata for distribution in __import__("itertools").islice('
    '__import__("importlib.metadata", fromlist=["distributions"]).distributions(), '
    f'{PACKAGE_EVIDENCE_LIMIT + 1}))], ensure_ascii=True)'
)


# A single expression keeps inspection out of the user's history and namespace.
# It summarizes only exact built-in values plus well-known array/table shapes;
# it never calls an arbitrary object's repr or walks its attributes.
VARIABLE_INSPECTION_EXPRESSION = r"""
(
    lambda _b, _g, _j, _s, _function_type, _builtin_function_type: (
        lambda _known_scientific_types: (
            lambda _names: _j.dumps(
                {
                    "variables": [
                        (
                            lambda _v, _t: {
                                "name": _n,
                                "typeName": _b.type.__getattribute__(_t, "__name__")[:256],
                                "shape": (
                                    _b.str(_b.tuple(_v.shape))[:4096]
                                    if _t in _known_scientific_types
                                    and _b.len(_v.shape) <= 8
                                    else None
                                ),
                                "size": (
                                    _b.len(_v)
                                    if _t
                                    in {
                                        _b.str,
                                        _b.bytes,
                                        _b.bytearray,
                                        _b.list,
                                        _b.tuple,
                                        _b.dict,
                                        _b.set,
                                        _b.frozenset,
                                        _b.range,
                                    }
                                    else (
                                        _b.int(_v.size)
                                        if _t in _known_scientific_types
                                        else None
                                    )
                                ),
                                "preview": (
                                    (_b.repr(_v[:160]) + ("..." if _b.len(_v) > 160 else ""))[
                                        :4096
                                    ]
                                    if _t in {_b.str, _b.bytes, _b.bytearray}
                                    else (
                                        _b.repr(_v)[:4096]
                                        if _t
                                        in {
                                            _b.int,
                                            _b.float,
                                            _b.complex,
                                            _b.bool,
                                            _b.type(None),
                                            _b.range,
                                        }
                                        else None
                                    )
                                ),
                            }
                        )(_g[_n], _b.type(_g[_n]))
                        for _n in _names[:200]
                    ],
                    "truncated": _b.len(_names) > 200,
                },
                separators=(",", ":"),
            )
        )(
            _b.sorted(
                _n
                for _n, _v in _g.items()
                if not _n.startswith("_")
                and _n not in {"In", "Out", "exit", "get_ipython", "open", "quit"}
                and _b.len(_n) <= 256
                and _b.type(_v)
                not in {_b.type(_s), _function_type, _builtin_function_type}
                and not _b.isinstance(_v, _b.type)
            )
        )
    )(
        {
            _candidate
            for _module_name, _type_name in {
                ("numpy", "ndarray"),
                ("pandas.core.frame", "DataFrame"),
                ("pandas.core.series", "Series"),
            }
            for _module in [_s.modules.get(_module_name)]
            if _b.type(_module) is _b.type(_s)
            for _candidate in [_b.vars(_module).get(_type_name)]
            if _b.isinstance(_candidate, _b.type)
        }
    )
)(
    __import__("builtins"),
    globals(),
    __import__("json"),
    __import__("sys"),
    __import__("builtins").type(lambda: None),
    __import__("builtins").type(__import__("builtins").len),
)
""".strip()

# Pages a table-like value without entering history or the user's namespace.  It runs in a
# fresh dict each time; the one view it remembers (sort and search order) lives on a private
# module and is keyed by the execution count, so any run invalidates it.
TABLE_PAGE_SOURCE = r"""
import json, math, reprlib, sys, time, types

MAX_COLUMNS = 1024
MAX_ROWS = 200
MAX_CELLS = 16384
MAX_CELL = 200
MAX_LABEL = 255
PROFILE_SECONDS = 6.0
PROFILE_BATCH = 2048
PROFILE_TRACKED_VALUES = 16384

_short = reprlib.Repr()
_short.maxstring = MAX_CELL
_short.maxother = MAX_CELL


def _cut(text, limit=MAX_CELL):
    return text if len(text) <= limit else text[:limit] + "\u2026"


def _cell(value, pd, np):
    if value is None:
        return None
    if isinstance(value, float):
        return None if math.isnan(value) else repr(value)
    if isinstance(value, str):
        return _cut(value)
    if isinstance(value, (bool, int)):
        return str(value)
    if pd is not None:
        if value is pd.NaT or value is pd.NA:
            return None
        if isinstance(value, pd.Timestamp):
            text = value.isoformat(sep=" ")
            return text[:-9] if text.endswith(" 00:00:00") else text
    if np is not None and isinstance(value, np.generic):
        if isinstance(value, (np.floating, np.datetime64)) and np.isnan(value):
            return None
        return _cut(str(value))
    return _cut(_short.repr(value))


class _FrameTable:
    def __init__(self, frame, pd, np):
        self.frame, self.pd, self.np = frame, pd, np
        self.length, self.column_count = frame.shape
        self.width = min(self.column_count, MAX_COLUMNS)

    def columns(self):
        types_ = self.pd.api.types
        result = []
        for index in range(self.width):
            dtype = self.frame.dtypes.iloc[index]
            kind = (
                "boolean" if types_.is_bool_dtype(dtype)
                else "integer" if types_.is_integer_dtype(dtype)
                else "number" if types_.is_float_dtype(dtype)
                else "datetime" if types_.is_datetime64_any_dtype(dtype)
                else "text" if types_.is_string_dtype(dtype) or types_.is_object_dtype(dtype)
                else "other"
            )
            result.append({
                "name": _cut(str(self.frame.columns[index]), 4095),
                "type": kind,
                "label": _cut(str(dtype), MAX_LABEL),
            })
        return result

    def matches(self, needle):
        mask = self.np.zeros(self.length, dtype=bool)
        for index in range(self.width):
            column = self.frame.iloc[:, index]
            found = column.astype(str).str.lower().str.contains(needle, regex=False)
            mask |= found.to_numpy(dtype=bool, na_value=False) & column.notna().to_numpy()
        return self.np.flatnonzero(mask)

    def order(self, positions, column, descending):
        keys = self.frame.iloc[:, column]
        if positions is not None:
            keys = keys.iloc[positions]
        keys = keys.reset_index(drop=True)
        options = dict(ascending=not descending, kind="stable", na_position="last")
        try:
            ordered = keys.sort_values(**options).index.to_numpy()
        except TypeError:
            ordered = keys.astype(str).where(keys.notna()).sort_values(**options).index.to_numpy()
        return ordered if positions is None else positions[ordered]

    def column_values(self, index, start, stop):
        return self.frame.iloc[start:stop, index].tolist()

    def rows(self, positions):
        part = self.frame.iloc[positions, : self.width]
        columns = [part.iloc[:, index].tolist() for index in range(self.width)]
        return [
            {
                "label": _cut(str(label), MAX_LABEL),
                "cells": [_cell(column[row], self.pd, self.np) for column in columns],
            }
            for row, label in enumerate(part.index.tolist())
        ]


class _ArrayTable:
    def __init__(self, array, np):
        self.array = array if array.ndim == 2 else array.reshape(-1, 1)
        self.np = np
        self.length, self.column_count = self.array.shape
        self.width = min(self.column_count, MAX_COLUMNS)

    def columns(self):
        kinds = {"b": "boolean", "i": "integer", "u": "integer", "f": "number", "M": "datetime",
                 "U": "text", "S": "text", "O": "text"}
        kind = kinds.get(self.array.dtype.kind, "other")
        label = _cut(str(self.array.dtype), MAX_LABEL)
        return [{"name": str(index), "type": kind, "label": label} for index in range(self.width)]

    def matches(self, needle):
        text = self.np.char.lower(self.array[:, : self.width].astype(str))
        return self.np.flatnonzero((self.np.char.find(text, needle) >= 0).any(axis=1))

    def order(self, positions, column, descending):
        keys = self.array[:, column] if positions is None else self.array[positions, column]
        if keys.dtype.kind in "biuf":
            keys = keys.astype(float)
            ordered = self.np.argsort(-keys if descending else keys, kind="stable")
        else:
            ordered = self.np.argsort(keys.astype(str), kind="stable")
            ordered = ordered[::-1] if descending else ordered
        return ordered if positions is None else positions[ordered]

    def column_values(self, index, start, stop):
        return self.array[start:stop, index].tolist()

    def rows(self, positions):
        return [
            {"label": str(position), "cells": [_cell(value, None, self.np) for value in row]}
            for position, row in zip(positions, self.array[positions, : self.width].tolist())
        ]


def _profile_value(value):
    text = str(value) if type(value) in (str, int, float, bool) else _short.repr(value)
    if len(text) <= MAX_CELL // 2:
        return text, False
    encoded = text.encode("utf-16-le", errors="replace")
    if len(encoded) <= 2 * MAX_CELL:
        return text, False
    return encoded[:2 * MAX_CELL].decode("utf-16-le", errors="ignore") + "\u2026", True


def _is_missing(value, pd, np):
    return (
        value is None
        or (pd is not None and (value is pd.NA or value is pd.NaT))
        or (isinstance(value, float) and math.isnan(value))
        or (np is not None and isinstance(value, (np.floating, np.datetime64)) and np.isnan(value))
    )


def _profile_table(table, columns, pd, np):
    deadline = time.monotonic() + PROFILE_SECONDS
    limit = PROFILE_TRACKED_VALUES // max(1, table.width)
    result = []
    for index, column in enumerate(columns):
        missing = 0
        counts = {}
        cap_reached = False
        represented = False
        low, high = None, None
        numeric = column["type"] in ("integer", "number")
        for start in range(0, table.length, PROFILE_BATCH):
            if time.monotonic() >= deadline:
                return None
            for value in table.column_values(index, start, start + PROFILE_BATCH):
                if _is_missing(value, pd, np):
                    missing += 1
                    continue
                if np is not None and isinstance(value, np.generic):
                    value = value.item()
                if numeric and type(value) in (int, float):
                    low = value if low is None or value < low else low
                    high = value if high is None or value > high else high
                if type(value) in (str, int, float, bool, bytes, complex):
                    key = (type(value), value)
                else:
                    # Keep the count bounded even for unhashable objects.
                    key = (type(value), _short.repr(value))
                    represented = True
                if key in counts or len(counts) < limit:
                    counts[key] = counts.get(key, 0) + 1
                else:
                    cap_reached = True
        bounds = {"min": str(low), "max": str(high)} if low is not None else None
        top = []
        clipped = False
        if bounds is None:
            for (_, value), count in sorted(counts.items(), key=lambda item: -item[1])[:3]:
                text, shortened = _profile_value(value)
                clipped |= shortened
                top.append({"value": text, "count": count})
        result.append({
            "missing": missing,
            "distinct": len(counts),
            "distinctLowerBound": cap_reached and not represented,
            **({"distinctApproximate": True, "topApproximate": True} if represented else {}),
            "range": bounds,
            "topTracked": cap_reached,
            "valuesClipped": clipped,
            "top": top,
        })
    if time.monotonic() >= deadline:
        return None
    return {"rowCount": table.length, "columns": result}


def scient_table_page(namespace, raw):
    request = json.loads(raw)
    name = request["name"]
    if name not in namespace:
        raise LookupError("No variable named %s." % name)
    value = namespace[name]
    pd, np = sys.modules.get("pandas"), sys.modules.get("numpy")
    if pd is not None and isinstance(value, pd.Series):
        table = _FrameTable(value.to_frame(), pd, np)
    elif pd is not None and isinstance(value, pd.DataFrame):
        table = _FrameTable(value, pd, np)
    elif np is not None and isinstance(value, np.ndarray) and value.ndim in (1, 2):
        table = _ArrayTable(value, np)
    else:
        raise TypeError("%s is not a table." % name)

    columns = table.columns()
    if request.get("profile"):
        totals = _profile_table(table, columns, pd, np)
        if totals is not None:
            return json.dumps({
                "columns": columns,
                "columnCount": table.column_count,
                "rowCount": table.length,
                "matchCount": table.length,
                "truncated": False,
                "offset": 0,
                "rows": [],
                "totals": totals,
            }, ensure_ascii=False, allow_nan=False)

    sort, needle = request["sort"], request["search"].strip().lower()
    if sort is not None and sort["column"] >= table.width:
        sort = None
    positions = None
    if sort is not None or needle:
        shell = getattr(sys.modules.get("IPython"), "get_ipython", lambda: None)()
        key = (name, id(value), table.length, getattr(shell, "execution_count", None),
               json.dumps(sort), needle)
        cache = sys.modules.get("_scient_table_view")
        if cache is None:
            cache = sys.modules["_scient_table_view"] = types.ModuleType("_scient_table_view")
            cache.view = None
        if key[3] is not None and cache.view is not None and cache.view[0] == key:
            positions = cache.view[1]
        else:
            positions = table.matches(needle) if needle else None
            if sort is not None:
                positions = table.order(positions, sort["column"], sort["descending"])
            cache.view = (key, positions)
    count = table.length if positions is None else len(positions)
    offset = min(request["offset"], count)
    limit = min(request["limit"], MAX_ROWS, max(1, MAX_CELLS // max(1, table.width)))
    window = (
        list(range(offset, min(count, offset + limit)))
        if positions is None
        else [int(position) for position in positions[offset : offset + limit]]
    )
    return json.dumps(
        {
            "columns": columns,
            "columnCount": table.column_count,
            "rowCount": table.length,
            "matchCount": count,
            "truncated": False,
            "offset": offset,
            "rows": table.rows(window) if window else [],
        },
        ensure_ascii=False,
        allow_nan=False,
    )
"""

MEDIA_TYPE_PATTERN = re.compile(
    r"^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$"
)
BINARY_JUPYTER_MEDIA_TYPES = {
    "application/pdf",
    "image/gif",
    "image/jpeg",
    "image/png",
    "image/webp",
}

class ProtocolViolation(Exception):
    """An inbound message violated the stateful bridge protocol."""


class StopRequested(Exception):
    """The host asked the bridge to stop while it was waiting for a kernel."""


class SourceConflict(Exception):
    """The submitted bytes no longer identify the requested saved source."""


# ---------------------------------------------------------------------------
# Framing
# ---------------------------------------------------------------------------


def _read_exact(n: int, stream: BinaryIO) -> bytes:
    data = b""
    while len(data) < n:
        chunk = stream.read(n - len(data))
        if not chunk:
            raise EOFError("Stream ended before requested bytes were read.")
        data += chunk
    return data


def read_frame(stream: BinaryIO) -> dict[str, Any]:
    """Read and decode one framed JSON object."""
    header = _read_exact(FRAME_HEADER.size, stream)
    (length,) = FRAME_HEADER.unpack(header)
    if length > MAX_FRAME:
        raise ValueError(f"Frame length {length} exceeds limit {MAX_FRAME}.")
    payload = _read_exact(length, stream)
    message = json.loads(payload.decode("utf-8"))
    if not isinstance(message, dict):
        raise ValueError("Protocol payload must be a JSON object.")
    return message


def encode_frame(message: dict[str, Any], limit: int = MAX_FRAME) -> bytes:
    payload = json.dumps(message, separators=(",", ":")).encode("utf-8")
    if len(payload) > limit:
        raise ValueError(f"Encoded payload {len(payload)} exceeds limit {limit}.")
    return FRAME_HEADER.pack(len(payload)) + payload


def strip_utf8_bom(data: bytes) -> bytes:
    return data[3:] if data.startswith(b"\xef\xbb\xbf") else data


def truncate_utf8(value: Any, maximum_bytes: int) -> tuple[str, bool]:
    text = value if isinstance(value, str) else str(value)
    encoded = text.encode("utf-8")
    if len(encoded) <= maximum_bytes:
        return text, False
    return encoded[:maximum_bytes].decode("utf-8", errors="ignore"), True


def validate_source_context(value: Any) -> Optional[dict[str, Any]]:
    """Validate source metadata without interpreting it as executable input."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ProtocolViolation("execute sourceContext must be an object.")
    kind = value.get("kind")
    if kind not in {"file", "cell", "selection"}:
        raise ProtocolViolation("execute sourceContext kind is invalid.")
    for key, maximum in (
        ("filePath", MAX_SOURCE_PATH),
        ("fileName", MAX_SOURCE_NAME),
        ("sourceBytesHash", MAX_SOURCE_HASH),
        ("sourceRevision", MAX_SOURCE_NAME),
    ):
        candidate = value.get(key)
        if candidate is not None and (
            not isinstance(candidate, str) or not candidate or len(candidate) > maximum
        ):
            raise ProtocolViolation(f"execute sourceContext {key} is invalid.")
    for key in ("startLine", "startColumn", "endLine", "endColumn"):
        candidate = value.get(key)
        if candidate is not None and (not isinstance(candidate, int) or candidate < 0):
            raise ProtocolViolation(f"execute sourceContext {key} is invalid.")
    saved = value.get("saved")
    if saved is not None and not isinstance(saved, bool):
        raise ProtocolViolation("execute sourceContext saved is invalid.")
    if saved is True and (
        not isinstance(value.get("filePath"), str)
        or not isinstance(value.get("sourceBytesHash"), str)
    ):
        raise ProtocolViolation(
            "A saved sourceContext requires filePath and sourceBytesHash."
        )
    return dict(value)


def validate_kernel_spec(value: Any) -> Optional[dict[str, Any]]:
    """Accept an exact kernel command from the host, or None for ipykernel here."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ProtocolViolation("start-kernel kernel must be an object or null.")
    argv = value.get("argv")
    if (
        not isinstance(argv, list)
        or not argv
        or not all(isinstance(part, str) and part for part in argv)
        # Jupyter substitutes inside an argument too, as in --connection-file={connection_file}.
        or not (
            value.get("pythonFeatures")
            or any("{connection_file}" in part for part in argv)
        )
    ):
        raise ProtocolViolation("start-kernel kernel argv must name {connection_file}.")
    language = value.get("language")
    if not isinstance(language, str) or not language:
        raise ProtocolViolation("start-kernel kernel language must be a non-empty string.")
    if value.get("interruptMode") not in {"signal", "message"}:
        raise ProtocolViolation("start-kernel kernel interruptMode must be signal or message.")
    expression = value.get("variablesExpression")
    if expression is not None and (not isinstance(expression, str) or not expression):
        raise ProtocolViolation("start-kernel kernel variablesExpression must be a string or null.")
    timeout = value.get("startupTimeoutSeconds")
    if timeout is not None and (not isinstance(timeout, int) or not 1 <= timeout <= 600):
        raise ProtocolViolation("start-kernel kernel startupTimeoutSeconds must be 1-600.")
    env = value.get("env")
    if env is not None and (
        not isinstance(env, dict)
        or not all(isinstance(k, str) and isinstance(v, str) for k, v in env.items())
    ):
        raise ProtocolViolation("start-kernel kernel env must map strings to strings.")
    resource_dir = value.get("resourceDir")
    if resource_dir is not None and (not isinstance(resource_dir, str) or not resource_dir):
        raise ProtocolViolation("start-kernel kernel resourceDir must be a non-empty string.")
    for flag in ("pythonFeatures", "interruptedReplyIsOk"):
        if value.get(flag) not in {None, True}:
            raise ProtocolViolation(f"start-kernel kernel {flag} must be true when present.")
    if env is not None:
        # Jupyter overlays kernelspec env after inheriting the bridge's env.
        return {**value, "env": {
            key: setting for key, setting in env.items()
            if key.upper() not in {"SCIENT_RESULTS_DIR", "SCIENT_PARAMETERS"}
        }}
    return value


def decode_variable_summary(plain: str) -> Any:
    """Read a kernel's text/plain summary: a JSON object, or a string literal holding one."""
    try:
        value = ast.literal_eval(plain)
    except (SyntaxError, ValueError):
        value = plain
    return json.loads(value) if isinstance(value, str) else value


def detach_protocol_stream() -> BinaryIO:
    """Move the protocol off file descriptor 1 and hand back the real pipe.

    After this returns, the only object in the process that can reach the
    transport is the returned stream: fd 1 points at ``/dev/null``, so a stray
    ``print``, a C extension writing to ``stdout``, or a child that inherits fd 1
    can no longer corrupt a frame.  ``os.dup`` produces a non-inheritable
    descriptor, so the duplicate does not leak into the kernel either.

    The stream is buffered on purpose: ``BufferedWriter.flush`` keeps writing
    until a partial pipe write completes, while a raw ``FileIO.write`` can return
    short and leave half a frame on the wire.
    """
    sys.stdout.flush()
    outbound_fd = os.dup(1)
    devnull_fd = os.open(os.devnull, os.O_WRONLY)
    try:
        os.dup2(devnull_fd, 1)
    finally:
        os.close(devnull_fd)
    return os.fdopen(outbound_fd, "wb")


# ---------------------------------------------------------------------------
# Outbound queue
# ---------------------------------------------------------------------------


class OutboundQueue:
    """Frames waiting to be written, with a high-water mark and no hard cap.

    Refusing a frame is not a real option: the frame describes something the
    user's code already did, and there is nowhere to put it back.  So the queue
    accepts everything and reports pressure instead, and the producer is expected
    to flush once ``pressured`` is true.  Memory stays bounded by that contract
    rather than by dropping output.
    """

    def __init__(
        self,
        high_water_frames: int = OUTBOUND_HIGH_WATER_FRAMES,
        high_water_bytes: int = OUTBOUND_HIGH_WATER_BYTES,
    ) -> None:
        self._queue: list[bytes] = []
        self._bytes = 0
        self._high_water_frames = high_water_frames
        self._high_water_bytes = high_water_bytes
        self._closed = False

    def put(self, frame: bytes) -> None:
        if self._closed:
            raise RuntimeError("Queue is closed.")
        self._queue.append(frame)
        self._bytes += len(frame)

    def pressured(self) -> bool:
        return (
            len(self._queue) >= self._high_water_frames
            or self._bytes >= self._high_water_bytes
        )

    def pending_bytes(self) -> int:
        return self._bytes

    def drain(self) -> list[bytes]:
        frames = self._queue
        self._queue = []
        self._bytes = 0
        return frames

    def close(self) -> None:
        self._closed = True


# ---------------------------------------------------------------------------
# Execute correlation
# ---------------------------------------------------------------------------


class ExecuteMapping:
    """Tracks the one execution Jupyter permits this bridge to run."""

    def __init__(self) -> None:
        self.active_request_id: Optional[str] = None
        self.active_msg_id: Optional[str] = None
        self.shell_reply: Optional[dict[str, Any]] = None
        self.iopub_busy = False
        self.iopub_idle = False
        self.interrupt_requested = False
        # Set per kernel, so it outlives each execution.
        self.interrupted_reply_is_ok = False

    def is_complete(self) -> bool:
        """Whether both channels have said everything they are going to say.

        ``iopub_busy`` is deliberately not required.  The busy status and the
        shell reply travel on independent channels, so a busy that is missed --
        or that a fast cell never publishes before going idle -- would otherwise
        leave the execution hanging forever.  Busy is still tracked, because the
        interrupt path needs to know the code actually started.
        """
        return self.shell_reply is not None and self.iopub_idle

    def execution_count(self) -> Optional[int]:
        """The kernel's own number for this run, also for runs that return nothing."""
        count = (self.shell_reply or {}).get("execution_count")
        return count if isinstance(count, int) and count >= 0 else None

    def outcome(self) -> str:
        """What the kernel's own reply says happened.

        The shell reply is the only honest source.  An interrupt that arrives
        after the code already finished must not turn a successful run into a
        cancellation, and a ``KeyboardInterrupt`` the user asked for must not be
        reported as the kind of failure an ordinary exception is.
        """
        reply = self.shell_reply
        if reply is None:
            # No reply at all: the kernel was interrupted hard enough to skip it,
            # or it died.  Only the first of those is a cancellation.
            return "cancelled" if self.interrupt_requested else "failed"
        status = reply.get("status")
        if status == "ok":
            return (
                "cancelled"
                if self.interrupt_requested and self.interrupted_reply_is_ok
                else "succeeded"
            )
        if status == "abort":
            return "cancelled"
        evalue = reply.get("evalue")
        if self.interrupt_requested and (
            reply.get("ename") in INTERRUPT_ERROR_NAMES
            or (isinstance(evalue, str) and evalue.startswith(INTERRUPT_ERROR_NAMES))
        ):
            return "cancelled"
        return "failed"

    def reset(self) -> None:
        self.active_request_id = None
        self.active_msg_id = None
        self.shell_reply = None
        self.iopub_busy = False
        self.iopub_idle = False
        self.interrupt_requested = False


# ---------------------------------------------------------------------------
# Inbound reader
# ---------------------------------------------------------------------------


class InboundReader:
    """Reads framed commands on a daemon thread and hands them to the loop.

    A blocking read on a pipe cannot be cancelled, which rules out both places
    it would otherwise live.  It cannot be a task, because the loop could never
    abandon it; and it cannot be ``asyncio.to_thread``, because the default
    executor's threads are joined at interpreter exit, so a thread parked in
    ``read`` would hang the process forever.  A daemon thread can simply be left
    parked, and the lockstep handoff below keeps it from reading ahead while the
    loop is still busy with the previous command.
    """

    def __init__(
        self,
        stream: BinaryIO,
        loop: asyncio.AbstractEventLoop,
        on_disconnect: Optional[Callable[[], None]] = None,
    ) -> None:
        self._stream = stream
        self._loop = loop
        self._on_disconnect = on_disconnect
        self._queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue(maxsize=1)
        self._taken = threading.Event()
        self._thread = threading.Thread(
            target=self._pump, name="scient-bridge-stdin", daemon=True
        )

    def start(self) -> None:
        self._thread.start()

    def _deliver(self, item: tuple[str, Any]) -> None:
        # ``maxsize=1`` plus the handshake in ``_pump`` means this cannot raise
        # ``QueueFull``: the thread does not read again until the loop has taken
        # the previous item.
        self._queue.put_nowait(item)
        if item[0] == "eof" and self._on_disconnect is not None:
            self._on_disconnect()

    def _pump(self) -> None:
        while True:
            try:
                item: tuple[str, Any] = ("frame", read_frame(self._stream))
            except EOFError:
                item = ("eof", None)
            except Exception as error:  # noqa: BLE001 - reported, not raised
                item = ("error", error)
            self._taken.clear()
            try:
                self._loop.call_soon_threadsafe(self._deliver, item)
            except RuntimeError:
                # The loop closed while we were blocked; there is nobody to tell.
                return
            self._taken.wait()
            if item[0] != "frame":
                return

    async def next(self) -> tuple[str, Any]:
        item = await self._queue.get()
        self._taken.set()
        return item


# ---------------------------------------------------------------------------
# Bridge
# ---------------------------------------------------------------------------


R_SAVED_ERROR_MARKER = "<scient-r-saved-file>"


def r_saved_file_code(code: str, path: str) -> str:
    # Ark drops srcrefs when rendering an error, so preserve them in the condition.
    lines = ", ".join(json.dumps(line, ensure_ascii=False) for line in code.split("\n"))
    filename = json.dumps(path, ensure_ascii=False)
    return f"""(function() {{
  old <- base::options(keep.source = TRUE)
  base::on.exit(base::options(old))
  text <- base::c({lines})
  path <- {filename}
  marker <- "{R_SAVED_ERROR_MARKER}"
  # R caps the printed parse filename. Give the parser a short name and restore it.
  src <- base::srcfilecopy("scient-source", text)
  parsed <- base::tryCatch(
    base::parse(text = text, srcfile = src, keep.source = TRUE),
    error = function(condition) {{
      message <- base::conditionMessage(condition)
      if (base::startsWith(message, "scient-source:"))
        message <- base::paste0(path, base::substring(message, 14L))
      base::stop(base::simpleError(base::paste0(marker, message)))
    }}
  )
  src$filename <- path
  result <- base::withCallingHandlers({{
    value <- base::list(value = NULL, visible = FALSE)
    refs <- base::attr(parsed, "srcref")
    for (i in base::seq_along(parsed)) {{
      expression <- base::as.expression(parsed[[i]])
      base::attr(expression, "srcref") <- refs[i]
      value <- base::withVisible(base::eval(expression, envir = .GlobalEnv))
      if (i < base::length(parsed) && value$visible) base::print(value$value)
    }}
    value
  }}, error = function(condition) {{
    calls <- base::rev(base::sys.calls())
    locations <- base::unique(base::unlist(base::lapply(calls, function(call) {{
      ref <- base::attr(call, "srcref")
      if (base::is.null(ref)) return(NULL)
      file <- utils::getSrcFilename(ref, full.names = TRUE)
      if (base::length(file) && base::nzchar(file[1L]))
        base::paste0("at ", base::normalizePath(file[1L], winslash = "/", mustWork = FALSE),
                     ":", ref[1L], ":", ref[5L])
    }})))
    base::stop(base::simpleError(
      base::paste(base::c(base::paste0(marker, base::conditionMessage(condition)), locations), collapse = "\\n"),
      base::conditionCall(condition)
    ))
  }})
  if (result$visible) result$value else base::invisible(result$value)
}})()"""


class ScientBridge:
    """Owns one kernel and translates between Scient and Jupyter."""

    def __init__(
        self,
        stdin_stream: BinaryIO,
        stdout_stream: BinaryIO,
        stderr_stream: Optional[TextIO] = None,
    ) -> None:
        self._stdin = stdin_stream
        self._stdout = stdout_stream
        self._stderr = stderr_stream or sys.stderr
        self._outbound = OutboundQueue()
        self._mapping = ExecuteMapping()
        self._session_id: Optional[str] = None
        self._generation = 1
        self._owner_token: Optional[str] = None
        self._peer_frame_limit = MAX_FRAME
        self._server_sequence = 0
        self._bridge_sequence = 0
        self._kernel_manager: Any = None
        self._kernel_client: Any = None
        self._kernel_pid: Optional[int] = None
        self._variables_expression: Optional[str] = VARIABLE_INSPECTION_EXPRESSION
        # Table pages are read by Python source, so only the default ipykernel serves them.
        self._serves_tables = True
        self._records_writes = False
        self._startup_timeout: int = STARTUP_TIMEOUT
        self._working_directory = os.path.realpath(os.getcwd())
        self._execution_task: Optional[asyncio.Task[None]] = None
        self._kernel_monitor_task: Optional[asyncio.Task[None]] = None
        self._recent_msg_ids: dict[str, str] = {}
        self._julia = False
        self._r = False
        self._julia_inputs: dict[int, str] = {}
        self._julia_document_request: Optional[str] = None
        self._kernel_transitioning = False
        self._running = True
        self._handshake_complete = False
        self._capabilities = ["execute", "interrupt", "restart", "shutdown", "variables", "tables"]
        self._stop = asyncio.Event()
        self._write_lock = asyncio.Lock()

    # -- outbound -----------------------------------------------------------

    def _send(
        self,
        msg_type: str,
        payload: dict[str, Any],
        request_id: Optional[str] = None,
    ) -> None:
        """Queue one frame.

        Synchronous on purpose: minting the sequence, encoding and queueing
        happen with no ``await`` between them, so two concurrent senders on this
        single-threaded loop cannot interleave into duplicated or out-of-order
        sequence numbers, and no lock is needed to say so.  The sequence is
        advanced only after the frame is queued, so an encode that fails does not
        leave a hole the transport would read as a lost message.
        """
        if self._session_id is None:
            raise ProtocolViolation("Cannot send a message before session identity is known.")
        frame = encode_frame(
            {
                "protocolVersion": PROTOCOL_VERSION,
                "type": msg_type,
                "sessionId": self._session_id,
                "generation": self._generation,
                "requestId": request_id,
                "sequence": self._bridge_sequence,
                "payload": payload,
            },
            self._peer_frame_limit,
        )
        self._outbound.put(frame)
        self._bridge_sequence += 1

    def _send_warning(
        self,
        code: str,
        detail: Optional[str] = None,
        request_id: Optional[str] = None,
    ) -> None:
        bounded = None if detail is None else truncate_utf8(detail, MAX_DETAIL)[0]
        self._send("warning", {"code": code, "detail": bounded}, request_id)

    def _send_fatal(self, reason: str) -> None:
        """Report an unrecoverable condition, best effort.

        A fatal is the last thing the transport will hear, so it must not itself
        raise: if the frame cannot even be queued, the reason still belongs in
        the diagnostic stream where a launch failure would be read.
        """
        bounded, _ = truncate_utf8(reason, MAX_DETAIL)
        if self._session_id is None:
            self._diag(f"Fatal before session identity was known: {bounded}")
            return
        try:
            self._send("fatal", {"reason": bounded})
        except Exception as error:  # noqa: BLE001 - diagnostics are the fallback
            self._diag(f"Could not report fatal '{bounded}': {error}")

    async def _flush(self) -> None:
        async with self._write_lock:
            frames = self._outbound.drain()
            if not frames:
                return
            # One joined write per flush: the frames are already length-prefixed,
            # so concatenating them preserves order at one syscall instead of N.
            # The write runs off-loop because it blocks while the transport is
            # behind, which is exactly the back-pressure this queue wants.
            try:
                await asyncio.to_thread(self._write_frames, b"".join(frames))
            except OSError as error:
                # The transport is gone.  There is nobody left to tell, so stop.
                self._diag(f"Outbound write failed: {error}")
                self._request_stop()

    def _write_frames(self, data: bytes) -> None:
        self._stdout.write(data)
        self._stdout.flush()

    def _diag(self, message: str) -> None:
        bounded, _ = truncate_utf8(message, MAX_DIAGNOSTIC)
        with contextlib.suppress(Exception):
            self._stderr.write(bounded + "\n")
            self._stderr.flush()

    def _request_stop(self) -> None:
        """Ask the run loop to finish.

        ``_running`` is the loop's predicate and ``_stop`` is what wakes it out
        of the read it is parked on; a caller should never have to remember to
        set both.
        """
        self._running = False
        if not self._stop.is_set():
            self._stop.set()

    # -- inbound validation -------------------------------------------------

    def _validate_message(self, message: dict[str, Any]) -> None:
        if message.get("protocolVersion") != PROTOCOL_VERSION:
            raise ProtocolViolation("Unsupported protocol version.")
        msg_type = message.get("type")
        if msg_type not in SERVER_MESSAGE_TYPES:
            raise ProtocolViolation(f"Unknown command type: {msg_type}")
        if message.get("sequence") != self._server_sequence:
            raise ProtocolViolation(
                f"Expected server sequence {self._server_sequence}, "
                f"received {message.get('sequence')}."
            )
        self._server_sequence += 1

        request_id = message.get("requestId")
        if msg_type in REQUEST_ID_TYPES:
            if not isinstance(request_id, str) or not request_id:
                raise ProtocolViolation(f"{msg_type} requires a requestId.")
        elif request_id is not None:
            raise ProtocolViolation(f"{msg_type} must not carry a requestId.")

        session_id = message.get("sessionId")
        generation = message.get("generation")
        if not isinstance(session_id, str) or not session_id:
            raise ProtocolViolation("sessionId must be a non-empty string.")
        if not isinstance(generation, int) or generation < 1:
            raise ProtocolViolation("generation must be a positive integer.")

        if msg_type == "hello":
            if self._handshake_complete:
                raise ProtocolViolation("hello was already received.")
            return
        if not self._handshake_complete or self._session_id is None:
            raise ProtocolViolation("hello must be the first command.")
        if session_id != self._session_id:
            raise ProtocolViolation("Session identity changed after handshake.")
        if generation != self._generation:
            raise ProtocolViolation(
                f"Expected generation {self._generation}, received {generation}."
            )

        payload = message.get("payload")
        if not isinstance(payload, dict):
            raise ProtocolViolation("payload must be an object.")
        if msg_type == "restart":
            next_generation = payload.get("nextGeneration")
            if next_generation != self._generation + 1:
                raise ProtocolViolation(
                    f"Restart must advance generation to {self._generation + 1}."
                )

    def _handle_hello(self, message: dict[str, Any]) -> None:
        payload = message.get("payload")
        if not isinstance(payload, dict):
            raise ProtocolViolation("hello payload must be an object.")
        owner_token = payload.get("ownerToken")
        frame_limit = payload.get("frameLimit")
        required = payload.get("requiredCapabilities")
        if not isinstance(owner_token, str) or not owner_token:
            raise ProtocolViolation("hello ownerToken must be a non-empty string.")
        if not isinstance(frame_limit, int) or frame_limit <= 0:
            raise ProtocolViolation("hello frameLimit must be positive.")
        if not isinstance(required, list) or not all(isinstance(item, str) for item in required):
            raise ProtocolViolation("hello requiredCapabilities must be a string array.")

        self._session_id = message["sessionId"]
        self._generation = message["generation"]
        self._owner_token = owner_token
        self._peer_frame_limit = min(frame_limit, MAX_FRAME)
        self._handshake_complete = True

        missing = set(required) - set(self._capabilities)
        if missing:
            self._send_fatal(f"Missing capabilities: {','.join(sorted(missing))}")
            self._request_stop()
            return
        self._send(
            "hello-ack",
            {
                "ownerToken": owner_token,
                "pid": os.getpid(),
                "platform": sys.platform,
                "capabilities": self._capabilities,
            },
        )

    def _ensure_kernel_monitor(self) -> None:
        if self._kernel_monitor_task is None or self._kernel_monitor_task.done():
            self._kernel_monitor_task = asyncio.create_task(self._monitor_kernel())

    async def _monitor_kernel(self) -> None:
        """Drain idle/late IOPub and detect a kernel that dies between cells."""
        last_liveness = time.monotonic()
        interval = IDLE_POLL_INTERVAL
        try:
            while self._running and not self._stop.is_set():
                if self._mapping.active_request_id is None and not self._kernel_transitioning:
                    if await self._drain_idle_iopub():
                        await self._flush()
                        interval = IDLE_POLL_INTERVAL
                    else:
                        interval = min(interval * 2, IDLE_POLL_MAX_INTERVAL)
                    now = time.monotonic()
                    if now - last_liveness >= LIVENESS_INTERVAL:
                        last_liveness = now
                        if not await self._kernel_alive():
                            await self._fail_fatal("The kernel process exited while idle.")
                            return
                else:
                    interval = IDLE_POLL_INTERVAL
                await asyncio.sleep(interval)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - reported as session loss
            await self._fail_fatal(f"Kernel communication failed while idle: {error}")

    async def _drain_idle_iopub(self) -> bool:
        if self._kernel_client is None:
            return False
        drained = 0
        pending_stream: Optional[tuple[Optional[str], str, str]] = None

        async def flush_stream() -> None:
            nonlocal pending_stream
            if pending_stream is None:
                return
            request_id, name, text = pending_stream
            pending_stream = None
            self._map_stream({"name": name, "text": text}, request_id)
            if self._outbound.pressured():
                await self._flush()

        while drained < MAX_IOPUB_BATCH:
            try:
                message = await self._kernel_client.get_iopub_msg(timeout=0)
            except queue.Empty:
                break
            drained += 1
            parent_id = message.get("parent_header", {}).get("msg_id")
            request_id = None if parent_id is None else self._recent_msg_ids.get(parent_id)
            if parent_id is None or request_id is not None:
                msg_type = message.get("msg_type")
                content = message.get("content", {})
                if msg_type == "stream" and isinstance(content, dict):
                    name = content.get("name", "stdout")
                    if name not in {"stdout", "stderr"}:
                        name = "stdout"
                    text = content.get("text", "")
                    if not isinstance(text, str):
                        text = str(text)
                    if pending_stream is not None:
                        prior_request, prior_name, prior_text = pending_stream
                        combined = prior_text + text
                        if (
                            prior_request == request_id
                            and prior_name == name
                            and len(combined.encode("utf-8")) <= MAX_STREAM_TEXT
                        ):
                            pending_stream = (request_id, name, combined)
                            continue
                        await flush_stream()
                    pending_stream = (request_id, name, text)
                else:
                    await flush_stream()
                    self._handle_iopub(msg_type, content, request_id)
                    if self._outbound.pressured():
                        await self._flush()
        await flush_stream()
        return drained > 0

    # -- kernel lifecycle ---------------------------------------------------

    @staticmethod
    def _make_kernel_manager(
        kernel: Optional[dict[str, Any]], kernel_ports: Optional[dict[str, Any]] = None
    ) -> Any:
        """Build the manager for this session's kernel.

        ``None`` means Python, and launches ``ipykernel`` inside this very
        interpreter: the server already chose the interpreter when it spawned the
        bridge.  Another language arrives as an exact command line, so no
        kernelspec installed elsewhere on the machine can redirect what runs the
        user's code, and the bridge never has to know the language.  Another
        Python arrives the same way, marked ``pythonFeatures``, and gets the same
        setup as this one.
        """
        from jupyter_client import AsyncKernelManager
        from jupyter_client.kernelspec import KernelSpec, KernelSpecManager

        class FixedKernelSpecManager(KernelSpecManager):
            def __init__(self, spec: Any) -> None:
                super().__init__()
                self._spec = spec

            def get_kernel_spec(self, _kernel_name: str) -> Any:
                return self._spec

        if kernel is None or kernel.get("pythonFeatures"):
            spec = KernelSpec(
                argv=[
                    *(
                        [sys.executable, "-m", "ipykernel_launcher"]
                        if kernel is None
                        else kernel["argv"]
                    ),
                    "--IPKernelApp.exec_lines="
                    + json.dumps(
                        ["exec(" + repr(PYTHON_RICH_DISPLAY_SETUP) + ", {})"]
                    ),
                    "-f",
                    "{connection_file}",
                ],
                display_name="Scient Python",
                language="python",
                env=dict((kernel or {}).get("env") or {}),
            )
        else:
            # An installed kernelspec keeps its own environment and resource
            # directory, so Jupyter substitutes {resource_dir} as it would.
            spec = KernelSpec(
                argv=list(kernel["argv"]),
                display_name="Scient " + kernel["language"],
                language=kernel["language"],
                interrupt_mode=kernel["interruptMode"],
                env=dict(kernel.get("env") or {}),
                resource_dir=kernel.get("resourceDir") or "",
            )
        manager = AsyncKernelManager(
            kernel_name="scient-kernel",
            kernel_spec_manager=FixedKernelSpecManager(spec),
        )

        if kernel_ports is not None:
            # These sockets were reserved and registered as private before the
            # bridge was started. Disable jupyter_client's own port cache so it
            # cannot silently replace the host-owned endpoint set.
            manager.ip = kernel_ports["ip"]
            manager.shell_port = kernel_ports["shell"]
            manager.iopub_port = kernel_ports["iopub"]
            manager.stdin_port = kernel_ports["stdin"]
            manager.hb_port = kernel_ports["heartbeat"]
            manager.control_port = kernel_ports["control"]
            manager.cache_ports = False
        return manager

    def _read_kernel_pid(self) -> int:
        pid = getattr(getattr(self._kernel_manager, "provisioner", None), "pid", None)
        if not isinstance(pid, int) or pid <= 0:
            raise RuntimeError("The kernel provisioner did not report a valid PID.")
        return pid

    async def _kernel_alive(self) -> bool:
        manager = self._kernel_manager
        if manager is None:
            return False
        try:
            return bool(await manager.is_alive())
        except Exception:  # noqa: BLE001 - an unanswerable kernel is a dead one
            return False

    async def _kernel_info(self) -> dict[str, Any]:
        msg_id = self._kernel_client.kernel_info()
        deadline = time.monotonic() + self._startup_timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise RuntimeError("The kernel did not answer kernel_info in time.")
            try:
                message = await self._kernel_client.get_shell_msg(timeout=remaining)
            except queue.Empty as error:
                raise RuntimeError("The kernel did not answer kernel_info in time.") from error
            if message.get("parent_header", {}).get("msg_id") == msg_id:
                content = message.get("content", {})
                return content if isinstance(content, dict) else {}

    async def _unless_stopped(self, waiting: Awaitable[Any]) -> Any:
        """Wait for a kernel, but give up at once when asked to stop.

        A kernel can hang before it answers.  The host force-stops a bridge that
        keeps waiting for it, and the kernel, in its own session, would live on.
        """
        answer = asyncio.ensure_future(waiting)
        stopped = asyncio.ensure_future(self._stop.wait())
        try:
            await asyncio.wait({answer, stopped}, return_when=asyncio.FIRST_COMPLETED)
            if not answer.done():
                raise StopRequested
            return answer.result()
        finally:
            answer.cancel()
            stopped.cancel()
            await asyncio.gather(answer, stopped, return_exceptions=True)

    async def _start_kernel(self, payload: dict[str, Any]) -> None:
        if self._kernel_manager is not None:
            raise ProtocolViolation("A kernel is already running.")
        working_directory = payload.get("workingDirectory") or os.getcwd()
        if not isinstance(working_directory, str):
            raise ProtocolViolation("start-kernel workingDirectory must be a string.")
        kernel = validate_kernel_spec(payload.get("kernel"))
        kernel_ports = payload.get("kernelPorts")
        if kernel_ports is not None:
            names = ("shell", "iopub", "stdin", "heartbeat", "control")
            if not isinstance(kernel_ports, dict) or kernel_ports.get("ip") != "127.0.0.1":
                raise ProtocolViolation(
                    "start-kernel kernelPorts must contain IPv4 loopback endpoints."
                )
            ports = [kernel_ports.get(name) for name in names]
            if any(type(port) is not int or port <= 0 or port >= 65536 for port in ports):
                raise ProtocolViolation(
                    "start-kernel kernelPorts must contain valid TCP ports."
                )
            if len(set(ports)) != len(ports):
                raise ProtocolViolation(
                    "start-kernel kernelPorts must contain five distinct TCP ports."
                )

        self._working_directory = os.path.realpath(working_directory)

        self._kernel_manager = self._make_kernel_manager(kernel, kernel_ports)
        python_features = kernel is None or bool(kernel.get("pythonFeatures"))
        self._variables_expression = (
            VARIABLE_INSPECTION_EXPRESSION if python_features else kernel["variablesExpression"]
        )
        self._serves_tables = python_features
        self._records_writes = python_features
        self._julia = (kernel or {}).get("language") == "julia"
        self._r = (kernel or {}).get("language", "").casefold() == "r"
        self._mapping.interrupted_reply_is_ok = bool((kernel or {}).get("interruptedReplyIsOk"))
        # Kernels that compile on first start (IJulia) ask for longer than ipykernel needs.
        self._startup_timeout = (kernel or {}).get("startupTimeoutSeconds") or STARTUP_TIMEOUT
        # ``stdout=DEVNULL`` is the other half of keeping the protocol intact.
        # ``detach_protocol_stream`` already moved the real pipe out of reach, so
        # this only stops the kernel from inheriting whatever now sits on fd 1 --
        # but a kernel writing into /dev/null is still a kernel whose output we
        # cannot see, and stdout is not where Jupyter puts anything we need.
        # stderr is left inherited on purpose: a kernel that fails to start
        # explains itself there, and that is what reaches the launch diagnostics.
        # ``jupyter_client`` replays these arguments on restart, so the
        # redirection survives every generation of this session.
        kernel_environment = os.environ.copy()
        # A scientific session is a rich-output surface, so Matplotlib should
        # publish figures through Jupyter rather than opening a window or using
        # a headless backend that silently discards ``show()``.  ipykernel
        # already depends on matplotlib-inline; importing Matplotlib remains
        # lazy and user code can still choose another backend explicitly.
        kernel_environment["MPLBACKEND"] = "module://matplotlib_inline.backend_inline"
        kernel_environment.setdefault("PLOTLY_RENDERER", "plotly_mimetype")
        await self._kernel_manager.start_kernel(
            cwd=working_directory,
            env=kernel_environment,
            stdout=subprocess.DEVNULL,
        )
        self._kernel_pid = self._read_kernel_pid()
        self._kernel_client = self._kernel_manager.client()
        self._kernel_client.start_channels()
        await self._unless_stopped(
            self._kernel_client.wait_for_ready(timeout=self._startup_timeout)
        )
        info = await self._unless_stopped(self._kernel_info())
        language = info.get("language_info", {})
        if not isinstance(language, dict):
            language = {}
        package_evidence = (
            await self._python_package_evidence()
            if str(language.get("name", "")).lower() == "python" and "SCIENT_RESULTS_DIR" in kernel_environment
            else None
        )
        self._send(
            "kernel-ready",
            {
                **({"packageEvidence": package_evidence} if package_evidence is not None else {}),
                "kernelPid": self._kernel_pid,
                "languageId": language.get("name", "python"),
                "languageVersion": language.get("version", "unknown"),
                "protocolVersion": PROTOCOL_VERSION,
                # A kernel without an inspection expression has no variables to offer.
                "capabilities": [
                    capability
                    for capability in self._capabilities
                    if (capability != "tables" or self._serves_tables)
                    and (capability != "variables" or self._variables_expression is not None)
                ],
            },
        )
        self._ensure_kernel_monitor()

    async def _python_package_evidence(self) -> Optional[dict[str, Any]]:
        try:
            reply = await self._evaluate_silently("packages", PACKAGE_EVIDENCE_EXPRESSION, 2.0)
            records = self._expression_value(reply) if reply.get("status") == "ok" else None
        except Exception:  # an unavailable inventory does not stop a run
            return None
        if not isinstance(records, list):
            return None
        packages = []
        remaining = min(self._peer_frame_limit // 2, 512 * 1024)
        for record in records:
            if len(packages) >= PACKAGE_EVIDENCE_LIMIT:
                break
            if not isinstance(record, list) or len(record) != 2 or not all(
                isinstance(value, str) and 0 < len(value) <= 2048 for value in record
            ):
                continue
            entry = {"name": record[0], "version": record[1]}
            remaining -= len(json.dumps(entry, ensure_ascii=True)) + 1
            if remaining < 0:
                break
            packages.append(entry)
        packages.sort(key=lambda entry: (entry["name"].lower(), entry["version"]))
        return {"packages": packages, "packagesTruncated": len(packages) < len(records)}

    def _resolve_source_path(
        self, source_context: dict[str, Any], require_file: bool = True
    ) -> str:
        raw_path = source_context.get("filePath")
        if not isinstance(raw_path, str) or not raw_path:
            raise SourceConflict("The source context did not name a project file.")
        root = os.path.normcase(os.path.realpath(self._working_directory))
        candidate = os.path.realpath(
            raw_path if os.path.isabs(raw_path) else os.path.join(root, raw_path)
        )
        try:
            inside = os.path.normcase(os.path.commonpath([root, candidate])) == root
        except ValueError:
            inside = False
        if not inside:
            raise SourceConflict("The source context points outside the compute project.")
        if require_file and not os.path.isfile(candidate):
            raise SourceConflict(f"The source file '{raw_path}' is no longer available.")
        return candidate

    def _verify_saved_source(self, code: str, source_context: dict[str, Any]) -> str:
        """Check bounded currently observable saved bytes against the request."""
        path = self._resolve_source_path(source_context)
        try:
            with open(path, "rb") as source_file:
                source_bytes = source_file.read(MAX_CODE + 1)
        except OSError as error:
            raise SourceConflict(f"The source file could not be read: {error}") from error
        if len(source_bytes) > MAX_CODE:
            raise SourceConflict(
                f"The source file '{source_context.get('filePath')}' exceeds the bridge code limit."
            )
        # The server decodes the file as UTF-8 text, which drops a byte order mark, so the code
        # and its hash never carry one. Python ignores it too; Windows editors often write it.
        source_bytes = strip_utf8_bom(source_bytes)
        expected = source_context.get("sourceBytesHash")
        digest = hashlib.sha256(source_bytes).hexdigest()
        expected_values = {digest, f"sha256:{digest}"}
        if expected not in expected_values:
            raise SourceConflict(
                f"The saved source changed before execution: '{source_context.get('filePath')}'."
            )
        if source_bytes != code.encode("utf-8"):
            raise SourceConflict(
                f"The submitted bytes do not match the saved source: '{source_context.get('filePath')}'."
            )
        return path

    def _canonicalize_source_context(
        self, source_context: dict[str, Any], native_saved_file: bool
    ) -> dict[str, Any]:
        """Resolve document identity before user code can change the kernel cwd."""
        canonical = dict(source_context)
        if canonical.get("filePath") is not None:
            canonical["filePath"] = self._resolve_source_path(
                source_context, require_file=native_saved_file
            )
        canonical.pop("tracebackFilename", None)
        return canonical

    def _execute_kernel(
        self,
        code: str,
        silent: bool,
        store_history: bool,
        source_context: Optional[dict[str, Any]],
    ) -> str:
        """Submit exact source bytes with optional native Jupyter metadata."""
        expressions = {"writes": WRITE_RECORD_EXPRESSION} if self._records_writes and not silent else {}
        if source_context is None:
            return self._kernel_client.execute(
                code,
                silent=silent,
                store_history=store_history,
                user_expressions=expressions,
                allow_stdin=False,
            )
        content = {
            "code": code,
            "silent": silent,
            "store_history": store_history,
            "user_expressions": expressions,
            "allow_stdin": False,
            "stop_on_error": True,
        }
        session = getattr(self._kernel_client, "session", None)
        shell_channel = getattr(self._kernel_client, "shell_channel", None)
        if session is None or shell_channel is None:
            raise ProtocolViolation("The selected Python kernel cannot carry source metadata.")
        message = session.msg("execute_request", content, metadata={"scient": source_context})
        shell_channel.send(message)
        return message["header"]["msg_id"]

    async def _cancel_execution_task(
        self,
        emit_completion: bool,
        outcome: str = "cancelled",
    ) -> Optional[str]:
        """Abandon the in-flight execution, optionally telling the server why.

        The outcome is a parameter rather than a constant because the reason
        differs: a restart or shutdown really did cancel the work, while a kernel
        that died underneath it has no outcome to report at all -- that is loss,
        and loss is reported about the session.
        """
        request_id = self._mapping.active_request_id
        task = self._execution_task
        self._execution_task = None
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._mapping.reset()
        if emit_completion and request_id is not None:
            self._send("execution-complete", {"outcome": outcome}, request_id)
        return request_id

    async def _restart_kernel(self, next_generation: int) -> None:
        if self._kernel_manager is None:
            raise ProtocolViolation("No kernel is running.")
        self._kernel_transitioning = True
        try:
            cancelled_request_id = await self._cancel_execution_task(emit_completion=False)
            self._recent_msg_ids.clear()
            self._julia_inputs.clear()
            if self._kernel_client is not None:
                with contextlib.suppress(Exception):
                    self._kernel_client.stop_channels()
            await self._kernel_manager.restart_kernel(now=True)
            self._kernel_pid = self._read_kernel_pid()
            self._kernel_client = self._kernel_manager.client()
            self._kernel_client.start_channels()
            await self._unless_stopped(
                self._kernel_client.wait_for_ready(timeout=self._startup_timeout)
            )
        finally:
            self._kernel_transitioning = False
        # Cancellation is a fact only after replacement succeeded.  If restart
        # fails, the session is lost and neither a cancellation nor a new
        # generation is claimed.
        if cancelled_request_id is not None:
            self._send(
                "execution-complete",
                {"outcome": "cancelled"},
                cancelled_request_id,
            )
        # Advanced before the frame is built so the envelope already carries the
        # new generation; the payload does not repeat it.
        self._generation = next_generation
        self._send("restarted", {"kernelPid": self._kernel_pid})

    async def _stop_kernel_process(self) -> None:
        manager = self._kernel_manager
        if manager is None or not manager.has_kernel:
            return
        try:
            await asyncio.wait_for(manager.shutdown_kernel(now=False), timeout=SHUTDOWN_TIMEOUT)
            if not manager.has_kernel or not await self._kernel_alive():
                return
            self._diag("Graceful kernel shutdown returned while the kernel was still alive.")
        except Exception as error:  # noqa: BLE001 - escalation is the handler
            self._diag(f"Graceful kernel shutdown failed: {error}")
        if not await self._kill_kernel():
            raise RuntimeError("The kernel did not stop after forced shutdown.")

    async def _kill_kernel(self) -> bool:
        """Force the kernel to exit, and say whether it is gone."""
        manager = self._kernel_manager
        if manager is None or not manager.has_kernel:
            return True
        try:
            await asyncio.wait_for(manager.shutdown_kernel(now=True), timeout=SHUTDOWN_TIMEOUT)
        except Exception as error:  # noqa: BLE001 - liveness below is the verdict
            self._diag(f"Forced kernel shutdown failed: {error}")
        try:
            return not manager.has_kernel or not await manager.is_alive()
        except Exception:  # noqa: BLE001 - a kernel nobody can check may still run
            return False

    async def _shutdown_kernel(self) -> None:
        self._kernel_transitioning = True
        cancelled_request_id = await self._cancel_execution_task(emit_completion=False)
        if self._kernel_client is not None:
            with contextlib.suppress(Exception):
                self._kernel_client.stop_channels()
        await self._stop_kernel_process()
        if cancelled_request_id is not None:
            self._send(
                "execution-complete",
                {"outcome": "cancelled"},
                cancelled_request_id,
            )
        self._send("shutdown-complete", {})

    async def _fail_fatal(self, reason: str) -> None:
        """Report the session as lost and wind the bridge down.

        No ``execution-complete`` is emitted.  An execution whose kernel vanished
        has no outcome the bridge can honestly claim, and the contract reports
        loss about the session rather than about the work it was doing.
        """
        self._mapping.reset()
        self._execution_task = None
        self._send_fatal(reason)
        with contextlib.suppress(Exception):
            await self._flush()
        self._request_stop()

    # -- execution ----------------------------------------------------------

    async def _handle_execute(self, payload: dict[str, Any], request_id: str) -> None:
        if self._kernel_client is None:
            raise ProtocolViolation("No kernel is running.")
        if self._mapping.active_request_id is not None:
            raise ProtocolViolation("An execution is already active.")
        code = payload.get("code")
        if not isinstance(code, str):
            raise ProtocolViolation("execute code must be a string.")
        if len(code.encode("utf-8")) > MAX_CODE:
            raise ProtocolViolation(f"execute code exceeds {MAX_CODE} bytes.")

        source_context = validate_source_context(payload.get("sourceContext"))
        native_saved_file = (
            source_context is not None
            and source_context.get("kind") == "file"
            and source_context.get("saved") is True
        )
        try:
            if source_context is not None:
                source_context = self._canonicalize_source_context(
                    source_context, native_saved_file
                )
                if native_saved_file:
                    self._verify_saved_source(code, source_context)
                # Never reuse a path as a compilation cache key, even for saved
                # files: retained functions must keep their original source.
                # Hex keeps arbitrary protocol ids inert in traceback filenames.
                source_context["tracebackFilename"] = (
                    "<scient-compute-source:" + request_id.encode("utf-8").hex() + ">"
                )
        except SourceConflict as error:
            # A source race is a failed execution, not a broken bridge.  Keep
            # the command correlated and tell the service why no native code ran.
            self._send("accepted", {}, request_id)
            self._send(
                "error",
                {
                    "name": "Scient:SourceConflict",
                    "value": truncate_utf8(str(error), MAX_ERROR_VALUE)[0],
                    "traceback": [
                        truncate_utf8(str(source_context.get("filePath", "<source>")), MAX_TRACEBACK_LINE)[0]
                    ],
                },
                request_id,
            )
            self._send("execution-complete", {"outcome": "failed"}, request_id)
            await self._flush()
            return

        if self._r and native_saved_file:
            code = r_saved_file_code(code, source_context["filePath"])
            source_context = None

        # Submitted before it is recorded as active: a submit that raises must
        # leave the session able to run the next cell, not holding its only
        # execution slot for work that never started.
        msg_id = self._execute_kernel(
            code,
            silent=bool(payload.get("silent", False)),
            store_history=bool(payload.get("storeHistory", True)),
            source_context=source_context,
        )
        self._mapping.active_request_id = request_id
        self._mapping.active_msg_id = msg_id
        self._julia_document_request = request_id if source_context is not None else None
        self._recent_msg_ids[msg_id] = request_id
        while len(self._recent_msg_ids) > 64:
            del self._recent_msg_ids[next(iter(self._recent_msg_ids))]
        self._send("accepted", {}, request_id)
        await self._flush()
        self._execution_task = asyncio.create_task(self._correlate(request_id, msg_id))

    def _require_idle_kernel(self) -> None:
        if self._kernel_client is None:
            raise ProtocolViolation("No kernel is running.")
        if self._kernel_transitioning:
            raise ProtocolViolation("The kernel is changing generation.")
        if self._mapping.active_request_id is not None:
            raise ProtocolViolation("An execution is already active.")

    async def _evaluate_silently(self, key: str, expression: str, timeout: float) -> dict[str, Any]:
        """Evaluate one user expression outside history and return its result record."""
        msg_id = self._kernel_client.execute(
            "",
            silent=True,
            store_history=False,
            user_expressions={key: expression},
            allow_stdin=False,
        )
        started = time.monotonic()
        deadline = started + timeout
        while time.monotonic() < deadline:
            try:
                message = await self._kernel_client.get_shell_msg(timeout=0)
            except queue.Empty:
                if not await self._kernel_alive():
                    raise RuntimeError("The kernel process exited during inspection.")
                interval = (
                    QUICK_REPLY_POLL_INTERVAL
                    if time.monotonic() - started < QUICK_REPLY_WINDOW
                    else IDLE_POLL_INTERVAL
                )
                await asyncio.sleep(interval)
                continue
            if message.get("parent_header", {}).get("msg_id") != msg_id:
                continue
            content = message.get("content", {})
            reply = content if isinstance(content, dict) else {}
            if reply.get("status") != "ok":
                raise RuntimeError("The kernel could not inspect its current state.")
            result = reply.get("user_expressions", {}).get(key, {})
            return result if isinstance(result, dict) else {}
        raise TimeoutError("Inspection timed out.")

    @staticmethod
    def _expression_value(expression: dict[str, Any]) -> Any:
        plain = expression.get("data", {}).get("text/plain")
        if not isinstance(plain, str):
            raise RuntimeError("The runtime returned an unreadable result.")
        return decode_variable_summary(plain)

    async def _handle_inspect_variables(self, request_id: str) -> None:
        """Return a bounded live namespace summary without entering history."""
        self._require_idle_kernel()
        try:
            if self._variables_expression is None:
                raise RuntimeError("This kernel does not provide variable inspection.")
            expression = await self._evaluate_silently(
                "scient_variables", self._variables_expression, INSPECTION_TIMEOUT
            )
            if expression.get("status") != "ok":
                raise RuntimeError("The runtime could not summarize its current variables.")
            decoded = self._expression_value(expression)
            variables = decoded.get("variables") if isinstance(decoded, dict) else None
            if not isinstance(variables, list):
                raise RuntimeError("The runtime returned an invalid variable list.")

            normalized: list[dict[str, Any]] = []
            for candidate in variables[:MAX_VARIABLES]:
                if not isinstance(candidate, dict):
                    continue
                name = candidate.get("name")
                type_name = candidate.get("typeName")
                if not isinstance(name, str) or not name or len(name) > MAX_VARIABLE_NAME:
                    continue
                if not isinstance(type_name, str) or not type_name:
                    continue
                shape = candidate.get("shape")
                size = candidate.get("size")
                preview = candidate.get("preview")
                normalized.append(
                    {
                        "name": name,
                        "typeName": type_name[:MAX_VARIABLE_TYPE],
                        "shape": shape[:MAX_VARIABLE_TEXT] if isinstance(shape, str) else None,
                        "size": size
                        if isinstance(size, int) and 0 <= size <= MAX_SAFE_JSON_INTEGER
                        else None,
                        "preview": preview[:MAX_VARIABLE_TEXT]
                        if isinstance(preview, str)
                        else None,
                    }
                )
            self._send(
                "variables",
                {
                    "variables": normalized,
                    "truncated": bool(decoded.get("truncated"))
                    or len(variables) > MAX_VARIABLES,
                    "error": None,
                },
                request_id,
            )
        except Exception as error:  # noqa: BLE001 - inspection is optional, not fatal
            detail, _ = truncate_utf8(str(error), MAX_DETAIL)
            self._send(
                "variables",
                {"variables": [], "truncated": False, "error": detail},
                request_id,
            )

    async def _handle_inspect_table(self, payload: dict[str, Any], request_id: str) -> None:
        """Return one bounded page of a table-like variable without entering history."""
        self._require_idle_kernel()
        try:
            if not self._serves_tables:
                raise RuntimeError("This kernel does not provide table paging.")
            name, query = payload.get("name"), payload.get("query")
            if not isinstance(name, str) or not name or not isinstance(query, dict):
                raise ProtocolViolation("inspect-table requires a name and a query.")
            request = json.dumps({**query, "name": name, "profile": payload.get("profile") is True})
            expression = await self._evaluate_silently(
                "scient_table",
                f"(lambda _ns: (exec({TABLE_PAGE_SOURCE!r}, _ns), "
                f"_ns['scient_table_page'](globals(), {request!r}))[1])({{}})",
                TABLE_TIMEOUT,
            )
            if expression.get("status") != "ok":
                raise RuntimeError(str(expression.get("evalue") or "The table could not be read."))
            table = self._expression_value(expression)
            if not isinstance(table, dict) or not isinstance(table.get("rows"), list):
                raise RuntimeError("The runtime returned an invalid table.")
            # Escaped text can outgrow a frame; fewer rows always fit, and the grid asks again.
            while True:
                try:
                    self._send("table", {"table": table, "error": None}, request_id)
                    return
                except ValueError:
                    if len(table["rows"]) <= 1:
                        raise
                    table["rows"] = table["rows"][: len(table["rows"]) // 2]
        except Exception as error:  # noqa: BLE001 - a failed page is reported, not fatal
            detail, _ = truncate_utf8(str(error), MAX_DETAIL)
            self._send("table", {"table": None, "error": detail}, request_id)

    async def _correlate(self, request_id: str, msg_id: str) -> None:
        """Pump both kernel channels until the execution is complete.

        Both channels are polled without blocking and the loop only sleeps when
        neither produced anything, so a chatty cell is drained at memory speed
        instead of paying a fixed poll timeout per message.

        Liveness is checked on the idle path rather than against a deadline: a
        cell may legitimately run for hours, so there is no honest timeout, but a
        kernel that has exited will never send the reply this loop waits for.
        """
        started = last_liveness = time.monotonic()
        try:
            while not self._mapping.is_complete():
                progressed = await self._drain_iopub(request_id, msg_id)
                if self._mapping.shell_reply is None and await self._poll_shell(msg_id):
                    progressed = True
                if progressed:
                    await self._flush()
                    continue
                now = time.monotonic()
                if now - last_liveness >= LIVENESS_INTERVAL:
                    last_liveness = now
                    if not await self._kernel_alive():
                        await self._fail_fatal("The kernel process exited while running code.")
                        return
                interval = (
                    QUICK_REPLY_POLL_INTERVAL
                    if now - started < QUICK_REPLY_WINDOW
                    else IDLE_POLL_INTERVAL
                )
                await asyncio.sleep(interval)

            completion: dict[str, Any] = {
                "outcome": self._mapping.outcome(),
                "executionCount": self._mapping.execution_count(),
            }
            writes = await self._read_write_record()
            if writes is not None:
                completion["writes"] = writes
            self._send("execution-complete", completion, request_id)
            self._mapping.reset()
            self._execution_task = None
            await self._flush()
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - reported as session loss
            await self._fail_fatal(f"Kernel communication failed: {error}")

    async def _read_write_record(self) -> Optional[dict[str, Any]]:
        """Files the finished cell was seen writing, or None when there is no usable record."""
        if not self._records_writes:
            return None
        try:
            expressions = (self._mapping.shell_reply or {}).get("user_expressions")
            result = expressions.get("writes") if isinstance(expressions, dict) else None
            # Jupyter omits user expressions on an exception, even when the cell wrote files.
            if not isinstance(result, dict):
                result = await self._evaluate_silently(
                    "writes", WRITE_RECORD_EXPRESSION, WRITE_RECORD_TIMEOUT
                )
            record = self._expression_value(result) if result.get("status") == "ok" else None
        except (asyncio.CancelledError, KeyboardInterrupt):
            raise
        except Exception:  # noqa: BLE001 - the server watches the project either way
            return None
        if not isinstance(record, dict):
            return None
        paths = record.get("paths")
        if not isinstance(paths, list) or not all(isinstance(path, str) for path in paths):
            return None
        kept = [path for path in paths if len(path) <= MAX_WRITE_RECORD_PATH]
        report: dict[str, Any] = {"paths": kept[:MAX_WRITE_RECORD_PATHS]}
        reads = record.get("reads")
        if isinstance(reads, list):
            usable = [
                {"path": read[0], "size": read[1], "modifiedAtNs": read[2], "changedAtNs": read[3]}
                for read in reads
                if isinstance(read, list)
                and len(read) == 4
                and isinstance(read[0], str)
                and len(read[0]) <= MAX_WRITE_RECORD_PATH
                and isinstance(read[1], int)
                and isinstance(read[2], str)
                and isinstance(read[3], str)
            ]
            report["reads"] = usable[:MAX_READ_RECORD_PATHS]
            report["readsTruncated"] = (
                record.get("readsTruncated") is True or len(usable) != len(reads) or len(usable) > MAX_READ_RECORD_PATHS
            )
            input_writes = record.get("inputWrites")
            if isinstance(input_writes, list):
                kept_writes = [
                    path for path in input_writes[:MAX_READ_RECORD_PATHS]
                    if isinstance(path, str) and len(path) <= MAX_WRITE_RECORD_PATH
                ]
                report["inputWrites"] = kept_writes
                report["readsTruncated"] = report["readsTruncated"] or len(kept_writes) != len(input_writes)
            outside = record.get("readsOutsideProject")
            if type(outside) is int and 0 <= outside <= MAX_READ_RECORD_PATHS:
                report["readsOutsideProject"] = outside
            outside_paths = record.get("outsideDataPaths")
            if isinstance(outside_paths, list):
                kept_outside = [
                    path for path in outside_paths[:64]
                    if isinstance(path, str) and 0 < len(path) <= MAX_WRITE_RECORD_PATH
                ]
                report["outsideDataPaths"] = kept_outside
                report["readsTruncated"] = report["readsTruncated"] or len(kept_outside) != len(outside_paths)
            directories = record.get("directoryReads")
            if isinstance(directories, list):
                valid = [
                    {"path": pair[0], "sha256": pair[1]}
                    for pair in directories[:128]
                    if isinstance(pair, list) and len(pair) == 2
                    and isinstance(pair[0], str) and len(pair[0]) <= MAX_WRITE_RECORD_PATH
                    and isinstance(pair[1], str) and re.fullmatch("[0-9a-f]{64}", pair[1])
                ]
                report["directoryReads"] = valid
                report["readsTruncated"] = report["readsTruncated"] or len(valid) != len(directories)
        return report

    async def _drain_iopub(self, request_id: str, msg_id: str) -> bool:
        drained = 0
        pending_stream: Optional[tuple[Optional[str], str, str]] = None

        async def flush_stream() -> None:
            nonlocal pending_stream
            if pending_stream is None:
                return
            target_request_id, name, text = pending_stream
            pending_stream = None
            self._map_stream({"name": name, "text": text}, target_request_id)
            if self._outbound.pressured():
                await self._flush()

        while drained < MAX_IOPUB_BATCH:
            try:
                message = await self._kernel_client.get_iopub_msg(timeout=0)
            except queue.Empty:
                break
            drained += 1
            parent_id = message.get("parent_header", {}).get("msg_id")
            target_request_id = (
                request_id
                if parent_id == msg_id
                else None
                if parent_id is None
                else self._recent_msg_ids.get(parent_id)
            )
            # Unknown parents can be stale Jupyter control traffic. Consuming
            # them is necessary, but claiming them as user output is not.
            if parent_id is not None and target_request_id is None:
                continue
            msg_type = message.get("msg_type")
            content = message.get("content", {})
            if msg_type == "stream" and isinstance(content, dict):
                name = content.get("name", "stdout")
                if name not in {"stdout", "stderr"}:
                    name = "stdout"
                text = content.get("text", "")
                if not isinstance(text, str):
                    text = str(text)
                if pending_stream is not None:
                    prior_request, prior_name, prior_text = pending_stream
                    combined = prior_text + text
                    if (
                        prior_request == target_request_id
                        and prior_name == name
                        and len(combined.encode("utf-8")) <= MAX_STREAM_TEXT
                    ):
                        pending_stream = (target_request_id, name, combined)
                        continue
                    await flush_stream()
                pending_stream = (target_request_id, name, text)
            else:
                await flush_stream()
                self._handle_iopub(msg_type, content, target_request_id)
            if self._outbound.pressured():
                await self._flush()
        await flush_stream()
        return drained > 0

    async def _poll_shell(self, msg_id: str) -> bool:
        try:
            reply = await self._kernel_client.get_shell_msg(timeout=0)
        except queue.Empty:
            return False
        if reply.get("parent_header", {}).get("msg_id") != msg_id:
            # A reply to something else, a leftover ``kernel_info`` say.  Consumed
            # so it cannot later be mistaken for this execution's reply.
            return True
        content = reply.get("content", {})
        self._mapping.shell_reply = content if isinstance(content, dict) else {}
        return True

    def _handle_iopub(
        self,
        msg_type: Any,
        content: Any,
        request_id: Optional[str],
    ) -> None:
        if not isinstance(content, dict):
            return
        if msg_type == "stream":
            self._map_stream(content, request_id)
        elif msg_type in {"execute_result", "display_data", "update_display_data"}:
            self._map_display(msg_type, content, request_id)
        elif msg_type == "clear_output":
            self._send(
                "display",
                {"kind": "clear-output", "wait": content.get("wait") is True},
                request_id,
            )
        elif (
            msg_type == "execute_input" and self._julia and request_id is not None
            and request_id == self._julia_document_request
        ):
            number = content.get("execution_count")
            if type(number) is int:
                self._julia_inputs[number] = request_id
                if len(self._julia_inputs) > 256:
                    del self._julia_inputs[next(iter(self._julia_inputs))]
        elif msg_type == "error":
            self._map_error(content, request_id)
        elif msg_type == "status" and request_id == self._mapping.active_request_id:
            status = content.get("execution_state")
            if status == "busy":
                self._mapping.iopub_busy = True
            elif status == "idle":
                self._mapping.iopub_idle = True

    def _map_stream(self, content: dict[str, Any], request_id: Optional[str]) -> None:
        stream_name = content.get("name", "stdout")
        if stream_name not in {"stdout", "stderr"}:
            stream_name = "stdout"
        text, truncated = truncate_utf8(content.get("text", ""), MAX_STREAM_TEXT)
        self._send("stream", {"stream": stream_name, "text": text}, request_id)
        if truncated:
            self._send_warning("output-truncated", "Stream text exceeded limit.", request_id)

    def _map_display(
        self,
        msg_type: str,
        content: dict[str, Any],
        request_id: Optional[str],
    ) -> None:
        data = content.get("data", {})
        if not isinstance(data, dict):
            return
        representations: list[dict[str, str]] = []
        retained_bytes = 0
        dropped: list[str] = []
        for raw_media_type, value in data.items():
            media_type = raw_media_type if isinstance(raw_media_type, str) else ""
            if (
                len(representations) >= MAX_REPRESENTATIONS
                or not MEDIA_TYPE_PATTERN.fullmatch(media_type)
            ):
                dropped.append(str(raw_media_type))
                continue
            if isinstance(value, str):
                encoded = value.encode("utf-8")
                if media_type in BINARY_JUPYTER_MEDIA_TYPES:
                    wire = {"mediaType": media_type, "encoding": "base64", "data": value}
                    decoded_bytes = (len(value) * 3) // 4
                elif len(encoded) <= MAX_INLINE_REPRESENTATION:
                    wire = {"mediaType": media_type, "encoding": "text", "data": value}
                    decoded_bytes = len(encoded)
                else:
                    wire = {
                        "mediaType": media_type,
                        "encoding": "base64",
                        "data": base64.b64encode(encoded).decode("ascii"),
                    }
                    decoded_bytes = len(encoded)
            else:
                try:
                    exact_json = json.dumps(
                        value,
                        ensure_ascii=False,
                        separators=(",", ":"),
                        allow_nan=False,
                    )
                except (TypeError, ValueError):
                    dropped.append(media_type)
                    continue
                encoded = exact_json.encode("utf-8")
                if len(encoded) <= MAX_INLINE_REPRESENTATION:
                    wire = {"mediaType": media_type, "encoding": "json", "data": exact_json}
                else:
                    wire = {
                        "mediaType": media_type,
                        "encoding": "base64",
                        "data": base64.b64encode(encoded).decode("ascii"),
                    }
                decoded_bytes = len(encoded)
            if decoded_bytes > MAX_REPRESENTATION_BUNDLE or (
                retained_bytes + decoded_bytes > MAX_REPRESENTATION_BUNDLE
            ):
                dropped.append(media_type)
                continue
            retained_bytes += decoded_bytes
            representations.append(wire)

        metadata_json: Optional[str] = None
        metadata = content.get("metadata")
        if isinstance(metadata, dict):
            try:
                candidate = json.dumps(
                    metadata,
                    ensure_ascii=False,
                    separators=(",", ":"),
                    allow_nan=False,
                )
            except (TypeError, ValueError):
                dropped.append("metadata")
            else:
                metadata_bytes = len(candidate.encode("utf-8"))
                if (
                    metadata_bytes <= MAX_REPRESENTATION_METADATA
                    and retained_bytes + metadata_bytes <= MAX_REPRESENTATION_BUNDLE
                ):
                    metadata_json = candidate
                elif metadata:
                    dropped.append("metadata")

        if not representations:
            self._send_warning(
                "output-truncated" if dropped else "runtime-warning",
                "Output carried no bounded representations.",
                request_id,
            )
            return

        display_id = None
        transient = content.get("transient")
        if isinstance(transient, dict):
            candidate_id = transient.get("display_id")
            if isinstance(candidate_id, str) and 0 < len(candidate_id) <= 256:
                display_id = candidate_id

        bundle = {"representations": representations, "metadataJson": metadata_json}
        if msg_type == "execute_result":
            count = content.get("execution_count")
            payload = {
                "kind": "execute-result",
                "bundle": bundle,
                "executionCount": count if isinstance(count, int) and count >= 0 else None,
            }
        elif msg_type == "update_display_data":
            if display_id is None:
                self._send_warning(
                    "runtime-warning",
                    "A display update without a valid display identity was ignored.",
                    request_id,
                )
                return
            payload = {"kind": "display-update", "bundle": bundle, "displayId": display_id}
        else:
            payload = {"kind": "display-data", "bundle": bundle, "displayId": display_id}
        try:
            self._send("display", payload, request_id)
        except ValueError:
            self._send_warning(
                "output-truncated",
                "Representation bundle exceeded frame limit.",
                request_id,
            )
            return
        if dropped:
            summary = ", ".join(dropped[:8])
            self._send_warning(
                "output-truncated",
                f"Some representations were dropped: {summary}.",
                request_id,
            )

    def _map_error(self, content: dict[str, Any], request_id: Optional[str]) -> None:
        name, _ = truncate_utf8(content.get("ename", "UnknownError"), MAX_ERROR_NAME)
        raw_value = content.get("evalue", "")
        wrapped_r_error = self._r and isinstance(raw_value, str) and R_SAVED_ERROR_MARKER in raw_value
        if wrapped_r_error:
            raw_value = raw_value.replace(R_SAVED_ERROR_MARKER, "", 1)
        value, _ = truncate_utf8(raw_value, MAX_ERROR_VALUE)
        if self._mapping.interrupt_requested and request_id == self._mapping.active_request_id and (
            name in INTERRUPT_ERROR_NAMES or value.startswith(INTERRUPT_ERROR_NAMES)
        ):
            return
        raw_traceback = content.get("traceback", [])
        traceback: list[str] = []

        def julia_frame(match: re.Match[str]) -> str:
            execution = self._julia_inputs.get(int(match[2]))
            if execution is None:
                return match[0]
            return match[1] + "<scient-compute-source:" + execution.encode("utf-8").hex() + ":1>:"

        if not wrapped_r_error and isinstance(raw_traceback, list):
            for line in raw_traceback[:MAX_TRACEBACK_LINES]:
                bounded, _ = truncate_utf8(line, MAX_TRACEBACK_LINE)
                if self._julia:
                    bounded = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", bounded)
                    bounded = re.sub(r"(@ (?:[\w.]+ )?)(?:\./)?In\[([0-9]{1,12})\]:(?=[0-9])", julia_frame, bounded)
                traceback.append(bounded)
        self._send("error", {"name": name, "value": value, "traceback": traceback}, request_id)
        if name == "StdinNotImplementedError":
            # The kernel runs with ``allow_stdin=False``, so a prompt never
            # reaches the bridge as an ``input_request`` to warn about -- it comes
            # back as this error.  Name the cause the user can actually act on.
            self._send_warning(
                "input-unsupported",
                "This session cannot read from standard input.",
                request_id,
            )

    # -- interrupt ----------------------------------------------------------

    async def _handle_interrupt(self, request_id: str) -> None:
        self._send("interrupt-result", {"result": await self._interrupt(request_id)}, request_id)

    async def _interrupt(self, request_id: str) -> str:
        """Deliver an interrupt and say what became of the signal.

        The four answers are distinct on purpose.  ``terminal`` means there was
        nothing left to stop, ``rejected`` means the bridge would not or could
        not signal, ``interrupted`` means the signal landed and the execution
        ended, and ``timeout`` means it landed and the execution did not.  What
        became of the execution itself still arrives as ``execution-complete``;
        this only answers whether the signal was delivered.
        """
        active = self._mapping.active_request_id
        if active is None:
            # The execution ended before the request arrived.  Terminal, not a
            # rejection: the caller got what it wanted, just not because of it.
            return "terminal"
        if active != request_id:
            return "rejected"
        if not await self._await_busy():
            return "terminal"
        if not await self._kernel_alive():
            return "terminal"
        self._mapping.interrupt_requested = True
        try:
            await self._kernel_manager.interrupt_kernel()
        except Exception as error:  # noqa: BLE001 - reported as a rejection
            self._mapping.interrupt_requested = False
            self._diag(f"Interrupt could not be delivered: {error}")
            return "rejected"
        return "interrupted" if await self._await_settled(request_id) else "timeout"

    async def _await_busy(self) -> bool:
        """Wait until the execution is actually running, and say if it survived.

        ``accepted`` means the execute request reached Jupyter, not that the
        kernel started running it.  A signal delivered in that window is lost,
        which would leave an infinite loop running forever, so the interrupt
        waits for the kernel to report itself busy first.
        """
        deadline = time.monotonic() + INTERRUPT_BUSY_TIMEOUT
        while True:
            if self._mapping.active_request_id is None:
                return False
            if self._mapping.iopub_busy:
                return True
            if time.monotonic() >= deadline:
                # Busy never arrived.  Signal anyway: a status message that got
                # missed is far likelier than a kernel that accepted the request
                # and never started it, and refusing would strand the user.
                return True
            await asyncio.sleep(IDLE_POLL_INTERVAL)

    async def _await_settled(self, request_id: str) -> bool:
        deadline = time.monotonic() + INTERRUPT_SETTLE_TIMEOUT
        while self._mapping.active_request_id == request_id:
            if time.monotonic() >= deadline:
                return False
            await asyncio.sleep(IDLE_POLL_INTERVAL)
        return True

    # -- dispatch and run loop ---------------------------------------------

    async def _dispatch(self, message: dict[str, Any]) -> None:
        self._validate_message(message)
        msg_type = message["type"]
        payload = message.get("payload", {})
        request_id = message.get("requestId")
        if msg_type == "hello":
            self._handle_hello(message)
        elif msg_type == "start-kernel":
            await self._start_kernel(payload)
        elif msg_type == "execute":
            await self._handle_execute(payload, request_id)
        elif msg_type == "interrupt":
            await self._handle_interrupt(request_id)
        elif msg_type == "inspect-variables":
            await self._handle_inspect_variables(request_id)
        elif msg_type == "inspect-table":
            await self._handle_inspect_table(payload, request_id)
        elif msg_type == "restart":
            await self._restart_kernel(payload["nextGeneration"])
        elif msg_type == "shutdown":
            await self._shutdown_kernel()
            self._request_stop()
        await self._flush()

    def _install_signal_handlers(self, loop: asyncio.AbstractEventLoop) -> None:
        """Turn a termination signal into an orderly kernel shutdown.

        ``jupyter_client`` starts the kernel in its own session, so a signal sent
        to the bridge's process group never reaches it.  Handling the signal here
        is what lets the bridge ask the kernel to exit, instead of leaving it to
        notice on its own that its parent died.
        """
        for name in ("SIGTERM", "SIGINT", "SIGHUP"):
            handled = getattr(signal, name, None)
            if handled is None:
                continue
            try:
                loop.add_signal_handler(handled, self._request_stop)
            except (NotImplementedError, RuntimeError, ValueError):
                # Windows event loops implement none of these.
                pass

    async def run(self) -> int:
        """Serve the host until it leaves.  Exit code 0 means no kernel is left behind."""
        loop = asyncio.get_running_loop()
        exit_code = 0
        self._install_signal_handlers(loop)
        reader = InboundReader(self._stdin, loop)
        reader.start()
        stopped = asyncio.ensure_future(self._stop.wait())
        try:
            while self._running:
                pending = asyncio.ensure_future(reader.next())
                done, _ = await asyncio.wait(
                    {pending, stopped}, return_when=asyncio.FIRST_COMPLETED
                )
                if pending not in done:
                    # Abandons the await, not the read: the reader thread is a
                    # daemon and may stay parked in ``read`` until exit.
                    pending.cancel()
                    self._diag("Stop requested.")
                    break
                kind, value = pending.result()
                if kind == "eof":
                    self._diag("stdin EOF: parent disconnected.")
                    break
                if kind == "error":
                    self._send_fatal(f"Protocol error: {value}")
                    with contextlib.suppress(Exception):
                        await self._flush()
                    break
                try:
                    await self._dispatch(value)
                except StopRequested:
                    self._diag("Stop requested.")
                    break
                except Exception as error:  # noqa: BLE001 - reported, then stop
                    self._send_fatal(f"Protocol error: {error}")
                    with contextlib.suppress(Exception):
                        await self._flush()
                    break
        finally:
            stopped.cancel()
            monitor = self._kernel_monitor_task
            if monitor is not None and monitor is not asyncio.current_task():
                monitor.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await monitor
            with contextlib.suppress(Exception):
                await self._cancel_execution_task(emit_completion=False)
            if self._kernel_client is not None:
                with contextlib.suppress(Exception):
                    self._kernel_client.stop_channels()
            if not await self._kill_kernel():
                exit_code = 1
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self._flush(), timeout=SHUTDOWN_TIMEOUT)
            self._outbound.close()
        return exit_code


async def _run(outbound: BinaryIO) -> int:
    return await ScientBridge(sys.stdin.buffer, outbound, sys.stderr).run()


def main() -> int:
    # First statement of the program on purpose: every later line, and every
    # library it imports, must already be unable to reach the protocol stream.
    outbound = detach_protocol_stream()
    return asyncio.run(_run(outbound))


if __name__ == "__main__":
    # Exit without the interpreter's own shutdown.  The inbound reader is a
    # daemon thread parked in a blocking read, so it holds that stream's
    # buffered-reader lock forever; finalization closes ``sys.stdin`` on the way
    # out, waits a second for a lock nobody will ever hand back, and then aborts
    # the whole process (``_enter_buffered_busy``).  The parent would see that
    # abort instead of the exit code below, and every clean shutdown would leave
    # a crash report behind.  ``run`` has already flushed the protocol stream and
    # closed the transport, so there is nothing left here worth crashing over.
    try:
        exit_code = main()
    except BaseException:  # noqa: BLE001 - reported like the interpreter would
        # Printed here rather than left to propagate: the abort above would
        # otherwise replace this failure's exit code with a crash signal.
        sys.excepthook(*sys.exc_info())
        exit_code = 1
    sys.stderr.flush()
    os._exit(exit_code)
