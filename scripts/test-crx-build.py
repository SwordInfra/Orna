#!/usr/bin/env python3
"""Verify the complete release-format CRX using a disposable test identity."""
import io, json, pathlib, subprocess, sys, tempfile, zipfile
from crx_package import public_der, extension_id, unpack_crx, verify_crx, load_payload, production_manifest, make_zip, build_crx, profile_bytes
payload=pathlib.Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root=pathlib.Path(tmp)
    key=root/'disposable-key.pem'
    subprocess.run(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',str(key)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    public=public_der(key)
    eid=extension_id(public)
    original=load_payload(payload)
    manifest=production_manifest(json.loads(original['manifest.json']),public)
    original['manifest.json']=json.dumps(manifest,separators=(',',':')).encode()
    crx=build_crx(make_zip(original),key,public)
    assert verify_crx(crx,public,manifest['version'])==eid
    with zipfile.ZipFile(io.BytesIO(unpack_crx(crx)[3])) as archive:
        assert set(archive.namelist())==set(original)
        assert json.loads(archive.read('manifest.json'))==manifest
        for name,data in original.items(): assert archive.read(name)==data, name
    for browser in ['edge','chrome']: assert profile_bytes(browser,eid,r2_account="a"*32)
    print('Complete release-format CRX verified:',len(original),'files')
