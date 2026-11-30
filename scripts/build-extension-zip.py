#!/usr/bin/env python3
"""Create a reproducible, root-relative extension ZIP on Linux."""
import json
import pathlib
import stat
import sys
import unicodedata
import zipfile

MAX_SIZE = 536870912
MAX_FILES = 20000
KEY_PATH = pathlib.Path(__file__).resolve().parent.parent / 'installer/macos/extension-public-key.txt'

def folded_name(name):
    return unicodedata.normalize('NFD', name).casefold()

def validate_name(name):
    parts = name.split('/')
    if any(not p or p in ('.', '..') or p.startswith('.') for p in parts):
        raise ValueError('Unsafe archive entry: ' + name)
    if any(c in name for c in ('\\', ':', '\x00')) or any(ord(c) < 32 for c in name):
        raise ValueError('Unsafe archive entry: ' + name)

def verify(archive, version):
    with zipfile.ZipFile(archive) as z:
        seen = set()
        total = 0
        for entry in z.infolist():
            validate_name(entry.filename)
            name = folded_name(entry.filename)
            total += entry.file_size
            if (name in seen or not stat.S_ISREG(entry.external_attr >> 16)
                    or total > MAX_SIZE or len(seen) >= MAX_FILES):
                raise ValueError('Unsafe archive content')
            seen.add(name)
        for name in seen:
            parents = pathlib.PurePosixPath(name).parents
            if any(str(parent) in seen for parent in parents):
                raise ValueError('Conflicting archive paths')
        manifest = json.loads(z.read('manifest.json'))
        if (manifest.get('version') != version
                or manifest.get('key') != KEY_PATH.read_text().strip()
                or z.testzip() is not None):
            raise ValueError('Invalid extension archive')
        return manifest

def build(payload, output):
    if payload.is_symlink() or not payload.is_dir():
        raise ValueError('Expected a payload directory')
    if output.exists() or output.is_relative_to(payload):
        raise ValueError('Expected a new archive outside the payload')
    files = []
    seen = set()
    total = 0
    for path in sorted(payload.rglob('*')):
        name = path.relative_to(payload).as_posix()
        validate_name(name)
        folded = folded_name(name)
        if folded in seen or path.is_symlink():
            raise ValueError('Unsafe or duplicate entry: ' + name)
        seen.add(folded)
        if path.is_dir():
            continue
        if not path.is_file():
            raise ValueError('Not a regular file: ' + name)
        total += path.stat().st_size
        if total > MAX_SIZE or len(files) >= MAX_FILES:
            raise ValueError('Payload too large')
        files.append((name, path))
    version = json.loads((payload / 'manifest.json').read_text())['version']
    try:
        with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for name, path in files:
                info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | 0o644) << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                z.writestr(info, path.read_bytes(), compresslevel=9)
        verify(output, version)
    except Exception:
        output.unlink(missing_ok=True)
        raise

if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--verify':
        verify(pathlib.Path(sys.argv[2]), sys.argv[3])
    elif len(sys.argv) == 3:
        build(pathlib.Path(sys.argv[1]).absolute(), pathlib.Path(sys.argv[2]).absolute())
    else:
        raise SystemExit('Usage: build-extension-zip.py PAYLOAD OUTPUT | --verify ZIP VERSION')
