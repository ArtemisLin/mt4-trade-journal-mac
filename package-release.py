"""Build deterministic, allowlisted offline and source archives. No network operations."""
from pathlib import Path
import argparse
import json
import re
import zipfile
from hashlib import sha256

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'dist'
APP = 'metatrader-journal-mac'
EA = 'mt4/MT4JournalBridge.mq4'
EX4 = 'MT4JournalBridge.ex4'
LOCK = 'mt4/bridge.sha256'
ASSETS = ('main.js', 'manifest.json', 'styles.css')
SOURCES = (
    '.gitattributes', '.github/workflows/desktop-tests.yml', 'src/bridge.cjs', 'tests/desktop.test.cjs', 'package-lock.json',
    'CONTRIBUTING.md', '.github/ISSUE_TEMPLATE/feedback.md', '.github/PULL_REQUEST_TEMPLATE.md',
    'README.md', '安装说明.txt', 'LICENSE', '.gitignore', 'manifest.json', 'styles.css',
    'versions.json', 'package.json', 'build.mjs', 'package-release.py', EA, LOCK, 'tests/test_package.py',
    'src/planning.cjs', 'src/workbench.cjs', 'tests/planning.test.cjs',
    'src/core.cjs', 'src/chart.cjs', 'src/replay.cjs', 'src/runtime.cjs',
    'src/layout.cjs', 'src/editor.cjs', 'src/plugin.cjs',
    'tests/plugin.test.cjs', 'tests/runtime.test.cjs',
)

def require(condition, message):
    if not condition:
        raise ValueError(message)

def source(name):
    path = ROOT / name
    require(path.resolve() == path and path.is_file(), 'Refusing missing or linked input: ' + name)
    b = path.read_bytes()
    text = b.decode('utf-8')
    require('\x00' not in text, 'Not a plain-text file: ' + name)
    sensitive = r'/(?:Users|home)/[^/\s]+/|[a-zA-Z]:\\Users\\|[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:ghp_|github_pat_|sk-proj-)[\w-]{16,}'
    require(not re.search(sensitive, text), 'Check paths or secrets in ' + name)
    return b

def output(relative):
    path = OUT / relative
    require(path.resolve() == path, 'Refusing linked output')
    path.parent.mkdir(parents=True, exist_ok=True)
    return path

def archive(name, mapping):
    # Explicit mapping, no traversal of plugin, vault or home directories.
    result = output(name + '.zip')
    with zipfile.ZipFile(result, 'w') as z:
        for relative, data in sorted(mapping.items()):
            entry = zipfile.ZipInfo(name + '/' + relative, (2000, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(entry, data)
    with zipfile.ZipFile(result) as z:
        require(z.testzip() is None and len(z.infolist()) == len(mapping), 'Invalid ZIP')
        for relative, data in mapping.items():
            require(z.read(name + '/' + relative) == data, 'ZIP mismatch: ' + relative)
    print(sha256(result.read_bytes()).hexdigest(), result.name)
    return result

def bridge_data(files, path):
    # MetaEditor outputs may vary between builds. Only ship the reviewed pair.
    entries = files[LOCK].decode('ascii').splitlines()
    require(len(entries) == 2 and re.fullmatch(r'[0-9a-f]{64}  MT4JournalBridge\.ex4', entries[0]), 'Invalid bridge lock')
    require(entries[1] == sha256(files[EA]).hexdigest() + '  ' + Path(EA).name, 'Unreviewed MQ4 source')
    if path is None:
        return None
    require(path.name == EX4 and path.is_file() and not path.is_symlink(), 'Expected a regular ' + EX4)
    require(1024 < path.stat().st_size < 4 * 1024 * 1024, 'Unexpected EX4 size')
    data = path.read_bytes()
    require(sha256(data).hexdigest() == entries[0][:64], 'Unreviewed EX4 binary')
    return data

def publish(version, files, binary):
    kit = {APP + '/' + name: files[name] for name in ASSETS}
    kit.update({'mt4/' + EX4: binary, 'source/' + Path(EA).name: files[EA],
                '安装说明.txt': files['安装说明.txt'], 'LICENSE': files['LICENSE']})
    desktop = archive('MT4-Trade-Journal-' + version, kit).read_bytes()
    artifacts = {name: files[name] for name in ASSETS}
    artifacts.update({EX4: binary, Path(EA).name: files[EA], 'MT4-Trade-Journal.zip': desktop,
                      'MT4-Trade-Journal-Mac.zip': desktop})
    artifacts['SHA256SUMS.txt'] = ''.join(sha256(data).hexdigest() + '  ' + name + '\n'
                                         for name, data in sorted(artifacts.items())).encode('ascii')
    for name, data in artifacts.items():
        output(version + '/' + name).write_bytes(data)
    require(set(p.name for p in (OUT / version).iterdir()) == set(artifacts), 'Unexpected file in release folder')
    print('Reviewed release assets in dist/' + version)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bridge', type=Path, help='Package a full release with the reviewed MT4JournalBridge.ex4')
    args = parser.parse_args()
    files = {n: source(n) for n in sorted(set(ASSETS + SOURCES))}
    binary = bridge_data(files, args.bridge)
    manifest = json.loads(files['manifest.json'])
    version = manifest['version']
    package = json.loads(files['package.json'])
    require(re.fullmatch(r'\d+\.\d+\.\d+', version) and version == package['version'], 'Version mismatch')
    require(manifest['id'] == APP == package['name'] and manifest['isDesktopOnly'], 'Wrong plugin ID/platform')
    require(re.fullmatch(r'[a-z]+(?:-[a-z]+)*', APP) and 'obsidian' not in APP and not APP.endswith('plugin'), 'Invalid community plugin ID')
    require(manifest['author'] == package['author'] == 'Gu Yu', 'Check author')
    require(json.loads(files['versions.json'])[version] == manifest['minAppVersion'], 'Check versions.json')
    require(version in files['安装说明.txt'].decode('utf8').splitlines()[0], 'Update the quick guide')
    require(json.loads(files['package-lock.json'])['version'] == version, 'Update package-lock.json')
    for name in ASSETS:
        output('release/' + name).write_bytes(files[name])
    archive('MT4-Trade-Journal-Source-' + version, {name: files[name] for name in SOURCES})
    if binary is not None:
        publish(version, files, binary)
    else:
        print('Source build only. Pass --bridge MT4JournalBridge.ex4 to create the desktop installer ZIP.')

if __name__ == '__main__':
    main()
