import { Inject, Injectable } from '@nestjs/common';
import { ApplicationConfig, HttpAdapterHost } from '@nestjs/core';
import { Agent, ClientRequestArgs, IncomingMessage, Server, request as httpRequest } from 'http';
import { Duplex, duplexPair } from 'stream';
import { TextDecoder } from 'util';
import { NestLensConfig, NESTLENS_CONFIG } from '../../nestlens.config';
import { NestLensApiException } from '../../api/exceptions/nestlens-api.exception';
import { ErrorCode } from '../../api/constants/error-codes';
import { isNestLensRequest } from '../../api/route-path';
import { DataMaskerService } from '../data-masker.service';
import { InternalLogger } from '../internal-logger';
import { environmentGate } from '../environment-gate';
import { STORAGE, StorageInterface } from '../storage/storage.interface';
import { unrecordedAgent } from '../unrecorded-calls';
import { REQUEST_ID_HEADER } from '../../watchers/request-id-header';
import {
  REPLAY_LIMITS,
  ReplayInputError,
  ReplayMethod,
  StrippedHeader,
  checkReplayPath,
  isOmittedBodyNote,
  prepareHeaders,
  unresolvedPlaceholders,
} from './replay-request';

/** What `ReplayService.replay` is asked to send. */
export interface ReplayInput {
  entryId: number;
  method: ReplayMethod;
  path: string;
  headers?: string[];
  body?: string;
}

export interface ReplayStatus {
  enabled: boolean;
  /** Why it is on or off, and what to write to change that. */
  reason: string;
  /** The values masking stores in place of the real ones: a draft holding one is refused. */
  placeholders: string[];
  limits: {
    pathLength: number;
    headers: number;
    headerValueLength: number;
    bodyLength: number;
    responseBytes: number;
    concurrent: number;
    timeoutMs: number;
  };
  docs: string;
}

export interface ReplayResult {
  /** The entry the replay started from. */
  replayOf: number;
  request: {
    method: ReplayMethod;
    path: string;
    /** As sent, masked as an entry's would be. */
    headers: Record<string, string>;
    /** What the editor held and the replay did not send, with the reason for each. */
    stripped: StrippedHeader[];
  };
  response: {
    status: number;
    headers: Record<string, string>;
    /** The body as text, masked; absent when it was over the limit or not text. */
    body?: string;
    /** Bytes read; at least this many when `truncated`. */
    size: number;
    truncated: boolean;
    binary: boolean;
  };
  duration: number;
  /** The id the request watcher gave the replayed request, when it recorded it. */
  requestId?: string;
}

const DOCS = 'https://nestlens-docs.vercel.app/docs/dashboard/request-replay';

/** A host as the recorded request named it: a name or an address, and a port. */
const HOST_HEADER = /^[A-Za-z0-9.-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/;

/**
 * A name no resolver answers (RFC 6761 §6.4). The connection is handed over in
 * process and never looked up; if that ever stopped being true, this is where
 * the lookup would go, and it fails.
 */
const UNREACHABLE_HOST = 'replay.nestlens.invalid';

/** The connection the agent hands its one request: the application's side of a pipe. */
class InProcessAgent extends Agent {
  constructor(private readonly connection: Duplex) {
    super({ keepAlive: false, maxSockets: 1 });
  }

  override createConnection(): Duplex {
    return this.connection;
  }
}

const firstValue = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/**
 * Replays a recorded request into this application, and nowhere else.
 *
 * The request is not sent over the network. NestLens opens a pipe, hands one
 * end to the application's own HTTP server as a new connection and writes the
 * request into the other, so there is no host, port or address for a caller to
 * choose: what it can choose is a method, a path on this application, headers
 * and a body. That is what makes this something other than a request-forgery
 * primitive with a dashboard in front of it.
 *
 * The connection itself is what marks the request as a replay. The request
 * watcher asks `originOf(socket)` and gets the entry it came from; no header
 * says so, so no client can claim it.
 */
@Injectable()
export class ReplayService {
  private readonly logger = new InternalLogger('NestLens');
  private readonly origins = new WeakMap<object, number>();
  private inFlight = 0;

  constructor(
    @Inject(NESTLENS_CONFIG) private readonly config: NestLensConfig,
    @Inject(STORAGE) private readonly storage: StorageInterface,
    private readonly masker: DataMaskerService,
    private readonly adapterHost: HttpAdapterHost,
    private readonly applicationConfig: ApplicationConfig,
  ) {}

  /** The entry a connection is replaying, when it is one NestLens opened. */
  originOf(socket: unknown): number | undefined {
    return typeof socket === 'object' && socket !== null ? this.origins.get(socket) : undefined;
  }

  status(): ReplayStatus {
    return { ...this.decide(), ...this.describe() };
  }

  async replay(input: ReplayInput): Promise<ReplayResult> {
    const decision = this.decide();
    if (!decision.enabled) {
      throw new NestLensApiException(ErrorCode.REPLAY_DISABLED, decision.reason);
    }

    const { path, headers, stripped } = this.read(input);

    const entry = await this.storage.findById(input.entryId);
    if (!entry) throw NestLensApiException.entryNotFound(input.entryId);
    if (entry.type !== 'request') {
      throw NestLensApiException.validationError(
        `Entry ${input.entryId} is a ${entry.type} entry; only an HTTP request can be replayed`,
      );
    }
    if (
      isNestLensRequest(
        entry.payload.path,
        this.config.path,
        this.applicationConfig.getGlobalPrefix(),
      )
    ) {
      throw NestLensApiException.validationError(
        'A request NestLens served itself is not replayed',
      );
    }

    const unresolved = unresolvedPlaceholders(
      { path, headers, body: input.body },
      this.masker.getMaskReplacement(),
    );
    if (unresolved.length > 0) {
      throw new NestLensApiException(
        ErrorCode.REPLAY_UNRESOLVED,
        `Masked values are still in the ${unresolved.join(', ')}. A masked value is not the ` +
          'value it replaced: type the real one or remove it before sending.',
        { unresolved },
      );
    }
    if (isOmittedBodyNote(input.body)) {
      throw new NestLensApiException(
        ErrorCode.REPLAY_UNRESOLVED,
        'The body is the note NestLens kept because the recorded body was too large to keep. ' +
          'Write the body to send, or leave it empty.',
        { unresolved: ['body'] },
      );
    }

    const server = this.adapterHost.httpAdapter?.getHttpServer?.() as unknown;
    if (!(server instanceof Server)) {
      throw new NestLensApiException(
        ErrorCode.REPLAY_UNAVAILABLE,
        'Replay hands the request to the application in process, which needs a plain HTTP ' +
          'server; this application serves HTTPS or HTTP/2, or has no HTTP server yet.',
      );
    }

    if (this.inFlight >= REPLAY_LIMITS.concurrent) {
      throw new NestLensApiException(
        ErrorCode.RATE_LIMITED,
        `${REPLAY_LIMITS.concurrent} replays are already running; wait for one to finish.`,
      );
    }

    // The recorded hostname, kept whatever `captureHeaders` says, then the
    // Host header, which an entry from before it has alone: the first that is
    // a host. Either can be the mask, by a term that covers one name only.
    const host =
      [
        entry.payload.hostname,
        Object.entries(entry.payload.headers ?? {}).find(
          ([name]) => name.toLowerCase() === 'host',
        )?.[1],
      ].find((candidate) => candidate !== undefined && HOST_HEADER.test(candidate)) ?? 'localhost';

    this.inFlight += 1;
    const startedAt = Date.now();
    try {
      const response = await this.dispatch(server, input.entryId, {
        method: input.method,
        path,
        headers: [['host', host], ...headers],
        body: input.body,
      });

      this.logger.log(
        `Replayed entry #${input.entryId}: ${input.method} ${this.masker.maskUrl(path)} answered ${response.status}`,
      );

      return {
        replayOf: input.entryId,
        request: {
          method: input.method,
          path: this.masker.maskUrl(path),
          headers: this.masker.maskHeaders(Object.fromEntries(headers)),
          stripped,
        },
        response: {
          status: response.status,
          headers: this.masker.maskHeaders(response.headers),
          ...this.shown(response),
        },
        duration: Date.now() - startedAt,
        requestId: response.requestId,
      };
    } finally {
      this.inFlight -= 1;
    }
  }

  /** On or off, and why, read on every call: the environment can change under a test. */
  private decide(): { enabled: boolean; reason: string } {
    const settings = this.config.replay;

    if (settings?.enabled !== true) {
      return {
        enabled: false,
        reason:
          'Request replay is off. Set replay: { enabled: true } in NestLensModule.forRoot() to ' +
          'switch it on; a replay runs the application code again, side effects included.',
      };
    }

    const { allowed, environment, variable } = environmentGate(
      this.config,
      settings.allowedEnvironments,
    );

    if (!allowed) {
      return {
        enabled: false,
        reason:
          `Request replay is switched on but not allowed in the '${environment}' environment ` +
          `(${variable}). Add '${environment}' to replay.allowedEnvironments to allow it there.`,
      };
    }

    return {
      enabled: true,
      reason: `Request replay is on in the '${environment}' environment.`,
    };
  }

  private describe(): Omit<ReplayStatus, 'enabled' | 'reason'> {
    return {
      // `***` is what the request watcher stored for a header before 0.21.0.
      placeholders: [this.masker.getMaskReplacement(), '***'],
      limits: {
        pathLength: REPLAY_LIMITS.pathLength,
        headers: REPLAY_LIMITS.headers,
        headerValueLength: REPLAY_LIMITS.headerValueLength,
        bodyLength: REPLAY_LIMITS.bodyLength,
        responseBytes: REPLAY_LIMITS.responseBytes,
        concurrent: REPLAY_LIMITS.concurrent,
        timeoutMs: this.timeoutMs(),
      },
      docs: DOCS,
    };
  }

  private timeoutMs(): number {
    const configured = this.config.replay?.timeoutMs;
    if (typeof configured !== 'number' || !Number.isFinite(configured) || configured <= 0) {
      return REPLAY_LIMITS.defaultTimeoutMs;
    }
    return Math.min(Math.round(configured), REPLAY_LIMITS.maxTimeoutMs);
  }

  /** The draft, checked, or a 400 that says which part and why. */
  private read(input: ReplayInput): {
    path: string;
    headers: Array<[string, string]>;
    stripped: StrippedHeader[];
  } {
    try {
      const path = checkReplayPath(
        input.path,
        this.config.path,
        this.applicationConfig.getGlobalPrefix(),
      );
      return { path, ...prepareHeaders(input.headers ?? []) };
    } catch (error) {
      if (error instanceof ReplayInputError) {
        throw NestLensApiException.validationError(error.message);
      }
      throw error;
    }
  }

  private dispatch(
    server: Server,
    entryId: number,
    draft: {
      method: ReplayMethod;
      path: string;
      headers: Array<[string, string]>;
      body?: string;
    },
  ): Promise<{
    status: number;
    headers: Record<string, string>;
    bytes: Buffer;
    size: number;
    truncated: boolean;
    requestId?: string;
  }> {
    const [client, inbound] = duplexPair();
    this.origins.set(inbound, entryId);
    server.emit('connection', inbound);

    const body = draft.body === undefined ? undefined : Buffer.from(draft.body, 'utf8');
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of draft.headers) {
      const existing = headers[name];
      headers[name] =
        existing === undefined
          ? value
          : [...(Array.isArray(existing) ? existing : [existing]), value];
    }
    if (body) headers['content-length'] = String(body.length);

    const options: ClientRequestArgs = {
      method: draft.method,
      path: draft.path,
      host: UNREACHABLE_HOST,
      headers,
      agent: unrecordedAgent(new InProcessAgent(client)),
    };

    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (outcome: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        outcome();
      };

      const outgoing = httpRequest(options, (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;

        const finish = (): void =>
          settle(() => {
            const flat: Record<string, string> = {};
            for (const [name, value] of Object.entries(response.headers)) {
              if (value !== undefined) flat[name] = Array.isArray(value) ? value.join(', ') : value;
            }
            resolve({
              status: response.statusCode ?? 0,
              headers: flat,
              bytes: truncated ? Buffer.alloc(0) : Buffer.concat(chunks),
              size,
              truncated,
              requestId: firstValue(response.headers[REQUEST_ID_HEADER]),
            });
            client.destroy();
          });

        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > REPLAY_LIMITS.responseBytes) {
            // Stop reading: an answer that streams for ever is not waited for.
            truncated = true;
            chunks.length = 0;
            finish();
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', finish);
        response.on('error', (error) => settle(() => reject(this.failed(error))));
      });

      const timer = setTimeout(() => {
        settle(() =>
          reject(
            new NestLensApiException(
              ErrorCode.REPLAY_TIMEOUT,
              `The application did not answer within ${this.timeoutMs()} ms. The handler may ` +
                'still be running: a replay that gives up only stops waiting.',
            ),
          ),
        );
        outgoing.destroy();
        client.destroy();
      }, this.timeoutMs());

      outgoing.on('error', (error) => settle(() => reject(this.failed(error))));
      outgoing.end(body);
    });
  }

  private failed(error: Error): NestLensApiException {
    return new NestLensApiException(
      ErrorCode.REPLAY_FAILED,
      `The replayed request failed before it was answered: ${error.message}`,
    );
  }

  /** The answer's body as the dashboard may show it: masked text, or nothing. */
  private shown(response: {
    headers: Record<string, string>;
    bytes: Buffer;
    size: number;
    truncated: boolean;
  }): { body?: string; size: number; truncated: boolean; binary: boolean } {
    const { size, truncated } = response;
    if (truncated) return { size, truncated, binary: false };
    if (response.bytes.length === 0) return { body: '', size, truncated, binary: false };

    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(response.bytes);
    } catch {
      return { size, truncated, binary: true };
    }

    const contentType = response.headers['content-type'] ?? '';
    if (/[/+]json\b/i.test(contentType)) {
      try {
        return {
          body: JSON.stringify(this.masker.maskBody(JSON.parse(text) as unknown)),
          size,
          truncated,
          binary: false,
        };
      } catch {
        // Declared JSON and is not: shown as the text it is, masked as text.
      }
    }

    const masked = this.masker.maskBody(text);
    return {
      body: typeof masked === 'string' ? masked : JSON.stringify(masked),
      size,
      truncated,
      binary: false,
    };
  }
}
