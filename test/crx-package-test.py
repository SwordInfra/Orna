import base64, hashlib, io, json, pathlib, plistlib, subprocess, sys, tempfile, unittest, zipfile
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
from crx_package import (ASSET_BASE, PRODUCTION_BROWSERS, INSTALL_PAGE, build_crx, verify_crx, public_der, extension_id, profile_bytes, production_manifest, make_zip, unpack_crx, load_payload)

class CRXPackage(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=pathlib.Path(self.tmp.name)
        self.key=self.root/'key.pem'
        subprocess.run(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',str(self.key)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        self.pub=public_der(self.key)
        self.eid=extension_id(self.pub)
        self.manifest={'manifest_version':3,'name':'Orna','version':'0.0.57','permissions':['storage'],'key':'old','background':{'service_worker':'src/background.js'},'externally_connectable':{'matches':[INSTALL_PAGE+'*']}}
        self.files={'manifest.json':json.dumps(production_manifest(self.manifest,self.pub)).encode(),'src/background.js':b'console.log("full runtime")','_locales/en/messages.json':b'{}','vendor/fixture.bin':b'\0\xff'}
    def test_identity_and_deterministic_full_crx(self):
        archive=make_zip(self.files)
        crx=build_crx(archive,self.key,self.pub)
        self.assertEqual(crx,build_crx(archive,self.key,self.pub))
        self.assertEqual(verify_crx(crx,self.pub,'0.0.57'),self.eid)
        manifest=json.loads(zipfile.ZipFile(io.BytesIO(unpack_crx(crx)[3])).read('manifest.json'))
        self.assertEqual(manifest['name'],'Orna')
        self.assertEqual(manifest['key'],base64.b64encode(self.pub).decode())
        self.assertEqual(manifest['update_url'],ASSET_BASE+'update.xml')
        self.assertEqual(manifest['permissions'],['storage'])
        self.assertEqual(manifest['externally_connectable'],{'matches':[INSTALL_PAGE+'*']})
        self.assertEqual(set(zipfile.ZipFile(io.BytesIO(unpack_crx(crx)[3])).namelist()),set(self.files))
        newer={**self.files,'manifest.json':json.dumps({**manifest,'version':'0.0.58'}).encode()}
        self.assertEqual(verify_crx(build_crx(make_zip(newer),self.key,self.pub),self.pub,'0.0.58'),self.eid)
    def test_reject_wrong_key_tampering_manifest_and_path(self):
        crx=build_crx(make_zip(self.files),self.key,self.pub)
        for tampered in [crx[:-1]+bytes([crx[-1]^1]),b'bad!'+crx[4:],crx[:20],crx[:8]+b'\xff'*4+crx[12:]]:
            with self.assertRaises(ValueError): verify_crx(tampered,self.pub,'0.0.57')
        with self.assertRaises(ValueError): verify_crx(crx,self.pub,'0.0.58')
        other=self.root/'other.pem'
        subprocess.run(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',str(other)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        with self.assertRaises(ValueError): build_crx(make_zip(self.files),other,self.pub)
        for path in ['../escape','src/../escape','src/Foo','src/a\\b','src/a.pem']:
            unsafe={**self.files,path:b'x'}
            if path=='src/Foo': unsafe['src/foo']=b'x'
            with self.assertRaises(ValueError): make_zip(unsafe)
        for change in [{'key':'wrong'},{'update_url':'https://example.test/update.xml'},{'permissions':['nativeMessaging']},{'manifest_version':2}]:
            modified={**self.files,'manifest.json':json.dumps({**production_manifest(self.manifest,self.pub),**change}).encode()}
            with self.assertRaises(ValueError): verify_crx(build_crx(make_zip(modified),self.key,self.pub),self.pub,'0.0.57')
    def test_reject_retired_installer_payload(self):
        for field in ('permissions', 'optional_permissions'):
            with self.assertRaises(ValueError):
                production_manifest({**self.manifest, field: ['nativeMessaging']}, self.pub)
        (self.root/'payload').mkdir()
        (self.root/'payload'/'installed-version.json').write_text('{}')
        with self.assertRaises(ValueError): load_payload(self.root/'payload')
        with self.assertRaises(ValueError): make_zip({**self.files, 'installed-version.json': b'{}'})
    def test_public_profile_scope(self):
        self.assertEqual(tuple(PRODUCTION_BROWSERS),('edge','chrome'))
    def test_profile_is_narrow_stable_and_removable(self):
        for browser,domain in [('edge','com.microsoft.Edge'),('chrome','com.google.Chrome')]:
            data=profile_bytes(browser,self.eid,r2_account='a'*32)
            self.assertEqual(data,profile_bytes(browser,self.eid,r2_account='a'*32))
            p=plistlib.loads(data)
            self.assertEqual(p['PayloadScope'],'User')
            self.assertFalse(p['PayloadRemovalDisallowed'])
            self.assertEqual(p['PayloadIdentifier'],'dev.swordlab.orna.crx.'+browser)
            content=p['PayloadContent'][0]['PayloadContent']
            self.assertEqual(list(content),[domain])
            self.assertEqual(content[domain]['Forced'][0]['mcx_preference_settings'],{'ExtensionInstallSources':[INSTALL_PAGE+'*',ASSET_BASE+'releases/*','https://'+'a'*32+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*'],'ExtensionInstallAllowlist':[self.eid]})
        with self.assertRaises(ValueError): profile_bytes('edge',self.eid)
        with self.assertRaises(ValueError): profile_bytes('edge',self.eid,r2_account='evil.example')
        self.assertNotEqual(profile_bytes('edge',self.eid,r2_account='a'*32),profile_bytes('chrome',self.eid,r2_account='a'*32))

if __name__=='__main__': unittest.main()
