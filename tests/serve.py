from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT.parent / 'app/src/main/assets'


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        routes = {
            '/': (ROOT / 'regression.html', 'text/html'),
            '/regression.js': (ROOT / 'regression.js', 'text/javascript'),
            **{'/assets/' + p.name: (p, 'text/javascript') for p in ASSETS.glob('*.js')},
        }
        resource = routes.get(self.path.split('?', 1)[0])
        if resource is None:
            self.send_error(404)
            return
        path, mime = resource
        body = path.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', mime + '; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', 8766), Handler).serve_forever()
