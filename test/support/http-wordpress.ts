import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SITE } from '../fake-wordpress.js';
import type { FakeWordPress } from '../fake-wordpress.js';

/** Serves the fake WordPress over HTTP on 127.0.0.1, for a server in a process of its own. */
export async function serveWordPress(wordpress: FakeWordPress): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const bytes = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) if (typeof value === 'string') headers.set(name, value);
      // The fake reads JSON from a string; other bodies, e.g. an image, are passed as they are.
      const json = /json/.test(request.headers['content-type'] ?? '');
      const controller = new AbortController();
      response.on('close', () => controller.abort());
      wordpress
        .fetch(`${SITE}${request.url ?? '/'}`, {
          method: request.method ?? 'GET',
          headers,
          ...(bytes.length > 0 && { body: json ? bytes.toString('utf8') : bytes }),
          signal: controller.signal,
        })
        .then(async (answer) => {
          response.writeHead(answer.status, { 'Content-Type': 'application/json' });
          response.end(Buffer.from(await answer.arrayBuffer()));
        })
        .catch(() => response.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
