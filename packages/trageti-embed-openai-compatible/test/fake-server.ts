import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  rawBody: string;
  body: { model: string; input: string[]; encoding_format: string };
}

export type Handler = (req: RecordedRequest, res: ServerResponse, callNumber: number) => void;

export interface FakeServer {
  url: string;
  port: number;
  requests: RecordedRequest[];
  setHandler(handler: Handler): void;
  close(): Promise<void>;
}

/** Deterministic vector for a text: component i is (length + i). Lets tests tell inputs apart. */
export function vectorFor(text: string, dimension: number): number[] {
  return Array.from({ length: dimension }, (_, i) => text.length + i);
}

export function jsonResponse(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

/** Handler that answers like a real server: one vector per input, in order. */
export function echoHandler(dimension: number): Handler {
  return (req, res) => {
    jsonResponse(res, 200, {
      object: 'list',
      data: req.body.input.map((text, index) => ({
        object: 'embedding',
        index,
        embedding: vectorFor(text, dimension),
      })),
    });
  };
}

export async function startFakeServer(initial: Handler): Promise<FakeServer> {
  let handler = initial;
  const requests: RecordedRequest[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const recorded: RecordedRequest = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        rawBody,
        body: JSON.parse(rawBody || '{}') as RecordedRequest['body'],
      };
      requests.push(recorded);
      handler(recorded, res, requests.length);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    setHandler(next) {
      handler = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
