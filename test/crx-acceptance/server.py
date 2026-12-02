import json
import pathlib
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

root = pathlib.Path(sys.argv[1])
meta = json.loads((root / 'metadata.json').read_text())
base = '/orna-crx-test/'
offer = root / 'offer'
initial, updated = meta['versions']
offer.write_text(initial)

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path.endswith('.crx'):
            print('CRX request referer:', self.headers.get('Referer'), flush=True)
        version = offer.read_text().strip()
        if path == base:
            mime, data = 'text/html', '<!doctype html><a id="install" href="'+base+'orna-test-'+initial+'.crx">Install test extension</a>'
        elif path == base+'update.xml':
            mime, data = 'text/xml', '<?xml version="1.0"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+meta['id']+'"><updatecheck codebase="'+meta['url']+'orna-test-'+version+'.crx" version="'+version+'"/></app></gupdate>'
        elif path in [base+'orna-test-'+v+'.crx' for v in (initial,updated)]:
            mime, data = 'application/x-chrome-extension', (root / path.split('/')[-1]).read_bytes()
        else:
            self.send_error(404)
            return
        if isinstance(data,str): data=data.encode()
        self.send_response(200)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.end_headers()
        self.wfile.write(data)

ThreadingHTTPServer(('127.0.0.1',8765),Handler).serve_forever()
