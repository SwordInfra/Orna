import base64
import hashlib
import json
import pathlib
import plistlib
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
from io import BytesIO

HERE = pathlib.Path(__file__).resolve().parent

def unpack(path):
    data = path.read_bytes()
    assert data[:4] == b'Cr24'
    version, length = struct.unpack('<II', data[4:12])
    assert version == 3
    return zipfile.ZipFile(BytesIO(data[12+length:]))

class FullPayload(unittest.TestCase):
    def test_full_runtime_and_ordinary_https_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            payload = root / 'payload'
            payload.mkdir()
            (payload / 'src').mkdir()
            (payload / 'src' / 'background.js').write_text('console.log("runtime")')
            (payload / 'vendor').mkdir()
            (payload / 'vendor' / 'library.js').write_text('const x=1')
            (payload / 'manifest.json').write_text(json.dumps({
                'manifest_version': 3, 'name': 'Orna', 'version': '0.0.55',
                'permissions': ['storage'],
                'key': 'old-public-key',
                'background': {'service_worker': 'src/background.js'}
            }))
            out = root / 'out'
            url = 'https://assets.swordlab.dev/orna/crx-ci/'+'a'*32+'/'
            account = 'b'*32
            r2_source = 'https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx-ci/'+'a'*32+'/*'
            subprocess.run([sys.executable, str(HERE/'prepare.py'), str(out), 'chrome', url, str(payload), account], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            meta = json.loads((out/'metadata.json').read_text())
            self.assertEqual(meta['versions'], ['0.0.55', '0.0.56', '0.0.57'])
            self.assertEqual(meta['url'], url)
            self.assertEqual(meta['title'], 'OrnaCI-C')
            self.assertEqual(meta['profileTitle'], 'Orna CRX Test chrome')
            for v in meta['versions']:
                with unpack(out/f'Orna-{v}.crx') as z:
                    manifest = json.loads(z.read('manifest.json'))
                    self.assertEqual(manifest['version'], v)
                    self.assertEqual(manifest['name'], meta['title'])
                    self.assertEqual(manifest['background']['service_worker'], 'src/background.js')
                    self.assertEqual(manifest['update_url'], url+'update.xml')
                    self.assertEqual(manifest['permissions'], ['storage'])
                    self.assertNotIn('installed-version.json', z.namelist())
                    self.assertEqual(z.read('src/background.js'), b'console.log("runtime")')
                    self.assertIn('vendor/library.js', z.namelist())
                    self.assertIn('status.js', z.namelist())
                    self.assertIn(b'id="direct-update"', z.read('status.html'))
                    self.assertIn((url+'Orna-0.0.57.crx').encode(), z.read('status.html'))
                    raw = hashlib.sha256(base64.b64decode(manifest['key'])).hexdigest()[:32]
                    self.assertEqual(''.join(chr(97+int(c,16)) for c in raw), meta['id'])
            profile = plistlib.loads((out/'Orna-chrome.mobileconfig').read_bytes())
            prefs = profile['PayloadContent'][0]['PayloadContent']['com.google.Chrome']['Forced'][0]['mcx_preference_settings']
            self.assertEqual(prefs, {'ExtensionInstallSources': ['https://swordlab.dev/products/orna/download/ci/'+'a'*32+'/*',url+'*', r2_source], 'ExtensionInstallAllowlist': [meta['id']]})
            self.assertEqual(profile['PayloadDisplayName'], meta['profileTitle'])
            self.assertEqual(profile['PayloadScope'], 'User')
            self.assertFalse(profile['PayloadRemovalDisallowed'])
            self.assertFalse((out/'disposable-key.pem').exists())

if __name__ == '__main__':
    unittest.main()
