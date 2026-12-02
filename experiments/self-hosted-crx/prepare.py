#!/usr/bin/env python3
"""Generate two disposable CRX3 releases and one ordinary profile. No product key."""
import hashlib
import io
import json
import pathlib
import plistlib
import struct
import subprocess
import sys
import uuid
import zipfile

ROOT = pathlib.Path(sys.argv[1]).resolve()
BROWSER = sys.argv[2]
DOMAIN = {'chrome': 'com.google.Chrome', 'edge': 'com.microsoft.Edge'}[BROWSER]
URL = 'http://127.0.0.1:8765/orna-crx-test/'
PROFILE = 'dev.swordlab.experimental.crx.' + BROWSER
TITLE = 'Orna CRX Test ' + BROWSER
ROOT.mkdir(parents=True, exist_ok=True)

def openssl(*args, data=None):
    return subprocess.run(['openssl', *args], input=data, stdout=subprocess.PIPE, check=True).stdout

def varint(n):
    b = bytearray()
    while n >= 128:
        b.append((n & 127) | 128)
        n >>= 7
    b.append(n)
    return bytes(b)

def field(n, value):
    return varint(n << 3 | 2) + varint(len(value)) + value

key = ROOT / 'disposable-key.pem'
openssl('genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', str(key))
public = openssl('pkey', '-in', str(key), '-pubout', '-outform', 'DER')
raw_id = hashlib.sha256(public).digest()[:16]
eid = ''.join(chr(97 + int(c, 16)) for c in raw_id.hex())
for version in ['1.0.0', '1.0.1']:
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('manifest.json', json.dumps({
            'manifest_version': 3, 'name': TITLE, 'version': version,
            'update_url': URL + 'update.xml', 'action': {'default_popup': 'status.html'}
        }))
        z.writestr('status.html', '<!doctype html><meta charset="utf-8"><p id="version"></p><button id="check">Check native update</button><p id="result"></p><script src="status.js"></script>')
        z.writestr('status.js', """document.querySelector('#version').textContent=chrome.runtime.getManifest().version;
document.querySelector('#check').onclick=()=>chrome.runtime.requestUpdateCheck((status,details)=>{
 document.querySelector('#result').textContent=JSON.stringify({status,details,error:chrome.runtime.lastError?.message});
});""")
    body = archive.getvalue()
    signed = field(1, raw_id)
    message = b'CRX3 SignedData\0' + struct.pack('<I', len(signed)) + signed + body
    signature = openssl('dgst', '-sha256', '-sign', str(key), data=message)
    proof = field(1, public) + field(2, signature)
    header = field(2, proof) + field(10000, signed)
    (ROOT / ('orna-test-' + version + '.crx')).write_bytes(b'Cr24' + struct.pack('<II', 3, len(header)) + header + body)
key.unlink()
prefs = {'ExtensionInstallSources': ['http://127.0.0.1/orna-crx-test/*'], 'ExtensionInstallAllowlist': [eid]}
payload = {'PayloadType': 'com.apple.ManagedClient.preferences', 'PayloadVersion': 1,
           'PayloadIdentifier': PROFILE + '.preferences', 'PayloadUUID': str(uuid.uuid4()).upper(),
           'PayloadDisplayName': TITLE,
           'PayloadContent': {DOMAIN: {'Forced': [{'mcx_preference_settings': prefs}]}}}
profile = {'PayloadType': 'Configuration', 'PayloadVersion': 1, 'PayloadIdentifier': PROFILE,
           'PayloadUUID': str(uuid.uuid4()).upper(), 'PayloadDisplayName': TITLE,
           'PayloadDescription': 'Disposable test. Only one extension ID and a loopback install source.',
           'PayloadOrganization': 'SwordLab experiment', 'PayloadScope': 'User',
           'PayloadRemovalDisallowed': False, 'PayloadContent': [payload]}
(ROOT / 'test.mobileconfig').write_bytes(plistlib.dumps(profile))
(ROOT / 'metadata.json').write_text(json.dumps({'id': eid, 'profile': PROFILE, 'title': TITLE, 'url': URL, 'domain': DOMAIN}))
print(json.dumps({'id': eid, 'profile': PROFILE, 'title': TITLE}))
