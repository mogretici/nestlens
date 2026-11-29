import { Injectable } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Server } from 'node:http';

const UNSPECIFIED = new Set(['0.0.0.0', '::', '']);

/**
 * This application's own address, read from the socket it listens on.
 *
 * The warehouse API and the webhook receiver are served by this application,
 * so the outgoing calls the HTTP client watcher records go to localhost and
 * nothing in CI reaches the network. Asking the server rather than assuming
 * port 3000 is what lets a test listen on any free port.
 */
@Injectable()
export class SelfUrl {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  to(path: string): string {
    const server = this.adapterHost.httpAdapter.getHttpServer() as Server;
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('The application is not listening on a TCP port.');
    }

    const host = UNSPECIFIED.has(address.address)
      ? '127.0.0.1'
      : address.family === 'IPv6'
        ? `[${address.address}]`
        : address.address;

    return `http://${host}:${address.port}${path}`;
  }
}
