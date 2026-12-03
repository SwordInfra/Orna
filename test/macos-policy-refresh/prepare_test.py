import pathlib, plistlib, subprocess, sys, tempfile, unittest, json

PREPARE = pathlib.Path(__file__).with_name('prepare.py')

class ProfileFormats(unittest.TestCase):
    def test_two_formats_preserve_user_scope_and_exact_policy_values(self):
        for mode in ('passive-launchservices', 'passive-direct-launchservices', 'passive-diagnostic-launchservices'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as d:
                root = pathlib.Path(d)
                subprocess.run([sys.executable, str(PREPARE), d, mode], check=True)
                meta = json.loads((root/'metadata.json').read_text())
                profile = plistlib.loads((root/'test.mobileconfig').read_bytes())
                self.assertEqual(profile['PayloadScope'], 'User')
                self.assertFalse(profile['PayloadRemovalDisallowed'])
                self.assertEqual(len(profile['PayloadContent']), 1)
                payload = profile['PayloadContent'][0]
                expected = {'ExtensionInstallSources':[meta['source'],meta['assetSource'],meta['r2Source']],
                            'ExtensionInstallAllowlist':[meta['id']]}
                if mode == 'passive-direct-launchservices':
                    self.assertEqual(meta['profileFormat'], 'direct')
                    self.assertEqual(payload['PayloadType'], 'com.microsoft.Edge')
                    self.assertEqual({k:v for k,v in payload.items() if not k.startswith('Payload')},expected)
                    self.assertNotIn('PayloadContent',payload)
                else:
                    self.assertEqual(meta['profileFormat'], 'mcx')
                    self.assertEqual(payload['PayloadType'],'com.apple.ManagedClient.preferences')
                    self.assertEqual(payload['PayloadContent'], {'com.microsoft.Edge':{'Forced':[{'mcx_preference_settings':expected}]}})
    def test_invalid_mode_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertNotEqual(subprocess.run([sys.executable,str(PREPARE),d,'unknown'],capture_output=True).returncode,0)

if __name__=='__main__':
    unittest.main()
