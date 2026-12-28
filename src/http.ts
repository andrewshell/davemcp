import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;

// An error left uncaught in a request handler would stop the server for everyone.
export function answer(handle: Handler): RequestListener {
  return async (req, res) => {
    const url = URL.parse(req.url ?? '/', 'http://x');
    if (!url) {
      res.writeHead(400).end();
      return;
    }
    try {
      await handle(req, res, url);
    } catch (err) {
      console.error(err);
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end();
    }
  };
}
