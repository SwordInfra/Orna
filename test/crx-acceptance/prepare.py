#!/usr/bin/env python3
"""Generate six disposable CRX3 releases and one ordinary profile. No product key."""
import json
import re
import pathlib
import subprocess
import sys
from urllib.parse import urlsplit

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]/'scripts'))
from crx_package import (build_crx, verify_crx, public_der, extension_id, make_zip, production_manifest, profile_bytes, load_payload)

ROOT = pathlib.Path(sys.argv[1]).resolve()
BROWSER = sys.argv[2]
DOMAIN = {'chrome': 'com.google.Chrome', 'edge': 'com.microsoft.Edge'}[BROWSER]
URL = sys.argv[3]
PAYLOAD = pathlib.Path(sys.argv[4]).resolve()
ACCOUNT = sys.argv[5]
parsed = urlsplit(URL)
if not re.fullmatch(r'https://assets\.swordlab\.dev/orna/crx-ci/[a-f0-9]{32}/', URL) or not re.fullmatch(r'[a-f0-9]{32}', ACCOUNT):
    raise ValueError('Fixture must use an isolated official HTTPS R2 path')
INSTALL_URL = 'https://swordlab.dev/products/orna/download/ci/' + parsed.path.split('/')[-2] + '/'
SOURCE = INSTALL_URL + '*'
R2_SOURCE = 'https://' + ACCOUNT + '.r2.cloudflarestorage.com/swordlab-downloads' + parsed.path + '*'
if PAYLOAD:
    original = json.loads((PAYLOAD/'manifest.json').read_text())
    version_parts = list(map(int, original['version'].split('.')))
    VERSIONS = ['.'.join(map(str,[*version_parts[:-1],version_parts[-1]+offset])) for offset in range(6)]
else:
    original = {'manifest_version': 3, 'permissions': ['storage'], 'action': {'default_popup': 'status.html'}}
    VERSIONS = [f'1.0.{offset}' for offset in range(6)]
PROFILE = 'dev.swordlab.experimental.crx.' + BROWSER
TITLE = 'OrnaCI-E' if BROWSER == 'edge' else 'OrnaCI-C'
PROFILE_TITLE = 'Orna CRX Test ' + BROWSER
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
        files['status.html']=b'<!doctype html><meta charset="utf-8"><p id="version"></p><button id="check">Check native update</button><p id="result"></p><p id="ready"></p><button id="activate" disabled>Activate staged update</button><script src="status.js"></script>'
        files['status.js']=b"""document.querySelector('#version').textContent=chrome.runtime.getManifest().version;
const result=document.querySelector('#result'),ready=document.querySelector('#ready'),activate=document.querySelector('#activate');
let staged='';
chrome.runtime.onUpdateAvailable.addListener(({version})=>{
 staged=version;ready.textContent=version;activate.disabled=false;
});
document.querySelector('#check').onclick=()=>{
 const check=document.querySelector('#check');
 check.disabled=true;
 try{
  const value=chrome.runtime.requestUpdateCheck((status,details)=>{
   result.textContent=JSON.stringify({status:typeof status==='object'?status.status:status,details:typeof status==='object'?{version:status.version}:details,error:chrome.runtime.lastError?.message});
  });
  if(value?.then)value.then(v=>{if(!result.textContent)result.textContent=JSON.stringify({status:v.status,details:{version:v.version}});},e=>{result.textContent=JSON.stringify({error:String(e)});});
 }catch(e){result.textContent=JSON.stringify({error:String(e)});}
};
activate.onclick=async()=>{
 if(!staged||ready.textContent!==staged)return;
 activate.disabled=true;
 await chrome.storage.local.set({ornaCiNativeReload:staged});
 chrome.runtime.reload();
};
"""
        package=build_crx(make_zip(files),key,public)
        if verify_crx(package,public,version,URL,experiment=True)!=eid: raise ValueError('Experiment identity mismatch')
        (ROOT / ('Orna-' + version + '.crx')).write_bytes(package)
finally:
    key.unlink(missing_ok=True)
(ROOT/('Orna-'+BROWSER+'.mobileconfig')).write_bytes(profile_bytes(BROWSER,eid,URL,sources=[SOURCE,URL+'*',R2_SOURCE],experiment=True))
(ROOT / 'metadata.json').write_text(json.dumps({'id': eid, 'profile': PROFILE, 'title': TITLE, 'profileTitle': PROFILE_TITLE, 'url': URL, 'domain': DOMAIN, 'versions': VERSIONS, 'fullPayload': bool(PAYLOAD), 'source': SOURCE, 'r2Source': R2_SOURCE, 'assetSource': URL+'*', 'installUrl': INSTALL_URL, 'browser': BROWSER, 'r2Account': ACCOUNT}))
print(json.dumps({'id': eid, 'profile': PROFILE, 'title': TITLE}))
