"""Exercise the release layout offline with inert test data, never a real EA."""
from hashlib import sha256
from pathlib import Path
import runpy
import tempfile
import unittest
import zipfile

pkg = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'package-release.py'))


class PackageTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.binary = self.root / pkg['EX4']
        self.data = b'inert fixture' * 200
        self.binary.write_bytes(self.data)
        self.files = {name: b'test' for name in (*pkg['ASSETS'], pkg['EA'], 'LICENSE', '安装说明.txt')}
        self.files[pkg['LOCK']] = (sha256(self.data).hexdigest() + '  MT4JournalBridge.ex4\n'
                                  + sha256(self.files[pkg['EA']]).hexdigest() + '  MT4JournalBridge.mq4\n').encode()

    def test_no_binary_is_required_for_source_build(self):
        self.assertIsNone(pkg['bridge_data'](self.files, None))
        self.files[pkg['EA']] += b'changed'
        with self.assertRaisesRegex(ValueError, 'MQ4'):
            pkg['bridge_data'](self.files, None)

    def test_incorrect_binary_is_rejected(self):
        self.binary.write_bytes(self.data[:-1] + b'!')
        with self.assertRaisesRegex(ValueError, 'Unreviewed EX4'):
            pkg['bridge_data'](self.files, self.binary)

    def test_release_separates_source_and_includes_only_expected_assets(self):
        data = pkg['bridge_data'](self.files, self.binary)
        out = self.root / 'dist'
        scope = pkg['publish'].__globals__
        self.addCleanup(scope.update, OUT=scope['OUT'])
        scope['OUT'] = out
        (self.root / 'compile.log').write_text('never publish')
        pkg['publish']('1.2.3', self.files, data)
        release = out / '1.2.3'
        names = {*pkg['ASSETS'], pkg['EX4'], 'MT4JournalBridge.mq4', 'MT4-Trade-Journal.zip', 'MT4-Trade-Journal-Mac.zip'}
        self.assertEqual({p.name for p in release.iterdir()}, names | {'SHA256SUMS.txt'})
        self.assertEqual((release / 'SHA256SUMS.txt').read_text(),
                         ''.join(sha256((release / n).read_bytes()).hexdigest() + '  ' + n + '\n' for n in sorted(names)))
        self.assertEqual((release / 'MT4-Trade-Journal.zip').read_bytes(), (release / 'MT4-Trade-Journal-Mac.zip').read_bytes())
        with zipfile.ZipFile(release / 'MT4-Trade-Journal.zip') as z:
            prefix = 'MT4-Trade-Journal-1.2.3/'
            paths = {pkg['APP'] + '/' + n for n in pkg['ASSETS']}
            paths.update({'mt4/MT4JournalBridge.ex4', 'source/MT4JournalBridge.mq4', '安装说明.txt', 'LICENSE'})
            self.assertEqual(set(z.namelist()), {prefix + p for p in paths})
            self.assertEqual(z.read(prefix + 'mt4/MT4JournalBridge.ex4'), (release / pkg['EX4']).read_bytes())
            self.assertEqual(z.read(prefix + 'source/MT4JournalBridge.mq4'), self.files[pkg['EA']])


if __name__ == '__main__':
    unittest.main()
