#!/usr/bin/env python3
"""Generate two disposable CRX3 releases and one ordinary profile. No product key."""
import json
import pathlib
import subprocess
import sys
from urllib.parse import urlsplit

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]/'scripts'))
from crx_package import (build_crx, verify_crx, public_der, extension_id, make_zip, production_manifest, profile_bytes, load_payload)

ROOT = pathlib.Path(sys.argv[1]).resolve()
BROWSER = sys.argv[2]
DOMAIN = {'chrome': 'com.google.Chrome', 'edge': 'com.microsoft.Edge'}[BROWSER]
URL = sys.argv[3] if len(sys.argv)>3 else 'http://127.0.0.1:8765/orna-crx-test/'
PAYLOAD = pathlib.Path(sys.argv[4]).resolve() if len(sys.argv)>4 else None
parsed = urlsplit(URL)
if parsed.path != '/orna-crx-test/' or parsed.query or parsed.fragment or parsed.username or parsed.password:
    raise ValueError('Invalid experiment URL')
if PAYLOAD and (parsed.scheme != 'https' or not parsed.hostname or not parsed.hostname.endswith('.trycloudflare.com') or parsed.port is not None):
    raise ValueError('Full payload requires trusted disposable HTTPS origin')
SOURCE = f'{parsed.scheme}://{parsed.hostname}{parsed.path}*'
if PAYLOAD:
    original = json.loads((PAYLOAD/'manifest.json').read_text())
    version_parts = list(map(int, original['version'].split('.')))
    version_parts[-1] += 1
    VERSIONS = [original['version'], '.'.join(map(str,version_parts))]
else:
    original = {'manifest_version': 3, 'permissions': ['storage'], 'action': {'default_popup': 'status.html'}}
    VERSIONS = ['1.0.0', '1.0.1']
PROFILE = 'dev.swordlab.experimental.crx.' + BROWSER
TITLE = 'Orna CRX Test ' + BROWSER
ROOT.mkdir(parents=True, exist_ok=True)

key = ROOT / 'disposable-key.pem'
subprocess.run(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',str(key)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
key.chmod(0o600)
public = public_der(key)
eid = extension_id(public)
try:
    for version in VERSIONS:
        files=load_payload(PAYLOAD) if PAYLOAD else {}
        manifest=production_manifest({**original,'name':TITLE,'version':version},public,URL)
        files['manifest.json']=json.dumps(manifest).encode()
        files['installed-version.json']=json.dumps({'version':version}).encode()
        files['status.html']=b'<!doctype html><meta charset="utf-8"><p id="version"></p><button id="check">Check native update</button><p id="result"></p><script src="status.js"></script>'
        files['status.js']=b"""document.querySelector('#version').textContent=chrome.runtime.getManifest().version;
document.querySelector('#check').onclick=()=>chrome.runtime.requestUpdateCheck((status,details)=>{
 document.querySelector('#result').textContent=JSON.stringify({status,details,error:chrome.runtime.lastError?.message});
});"""
        package=build_crx(make_zip(files),key,public)
        if verify_crx(package,public,version,URL,experiment=True)!=eid: raise ValueError('Experiment identity mismatch')
        (ROOT / ('orna-test-' + version + '.crx')).write_bytes(package)
finally:
    key.unlink(missing_ok=True)
(ROOT/'test.mobileconfig').write_bytes(profile_bytes(BROWSER,eid,URL,sources=[SOURCE],experiment=True))
(ROOT / 'metadata.json').write_text(json.dumps({'id': eid, 'profile': PROFILE, 'title': TITLE, 'url': URL, 'domain': DOMAIN, 'versions': VERSIONS, 'fullPayload': bool(PAYLOAD), 'source': SOURCE}))
print(json.dumps({'id': eid, 'profile': PROFILE, 'title': TITLE}))
