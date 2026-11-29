/**
 * `openTelemetry.traceUrl` becomes an `href` on every entry's page.
 *
 * So it is held to http(s) when the module is built, and the ids put into it
 * are checked and encoded every time a link is made.
 */
import { describe, expect, it } from 'vitest';
import { NestLensModule } from '../../nestlens.module';
import { assertTraceUrl, traceLinkFor } from '../../core/trace-context';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_ID = '00f067aa0ba902b7';

describe('openTelemetry.traceUrl', () => {
  it.each([
    'javascript:alert(document.cookie)//{traceId}',
    'JAVASCRIPT:alert(1)//{traceId}',
    'data:text/html,<script>alert(1)</script>{traceId}',
    'vbscript:msgbox({traceId})',
    'file:///etc/passwd?{traceId}',
  ])('refuses %s at startup', (traceUrl) => {
    expect(() => NestLensModule.forRoot({ openTelemetry: { traceUrl } })).toThrow(
      /must be http: or https:/,
    );
  });

  it('refuses a template without {traceId}, which would link every entry to one page', () => {
    expect(() =>
      NestLensModule.forRoot({ openTelemetry: { traceUrl: 'https://grafana.example.com/' } }),
    ).toThrow(/no \{traceId\} placeholder/);
  });

  it('refuses a template that is not a URL', () => {
    expect(() => assertTraceUrl('grafana/{traceId}')).toThrow(/is not a URL/);
  });

  it('accepts http and https, and no template at all', () => {
    expect(() =>
      assertTraceUrl('https://grafana.example.com/explore?traceId={traceId}'),
    ).not.toThrow();
    expect(() =>
      assertTraceUrl('http://localhost:16686/trace/{traceId}?uiFind={spanId}'),
    ).not.toThrow();
    expect(() => assertTraceUrl(undefined)).not.toThrow();
  });

  it('is not checked when NestLens is off, which builds nothing that renders it', () => {
    expect(() =>
      NestLensModule.forRoot({
        enabled: false,
        openTelemetry: { traceUrl: 'javascript:{traceId}' },
      }),
    ).not.toThrow();
  });
});

describe('traceLinkFor', () => {
  const template = 'https://jaeger.example.com/trace/{traceId}?uiFind={spanId}';

  it('puts the ids into the template', () => {
    expect(traceLinkFor(template, { traceId: TRACE_ID, spanId: SPAN_ID })).toBe(
      `https://jaeger.example.com/trace/${TRACE_ID}?uiFind=${SPAN_ID}`,
    );
  });

  it('makes no link from an id that is not one, whatever storage handed back', () => {
    for (const traceId of [
      '"><script>',
      `${TRACE_ID}&x=1`,
      TRACE_ID.toUpperCase(),
      '',
      undefined,
    ]) {
      expect(traceLinkFor(template, { traceId }), String(traceId)).toBeUndefined();
    }
  });

  it('leaves out a span id that is not one, and keeps the trace link', () => {
    expect(traceLinkFor(template, { traceId: TRACE_ID, spanId: '../../admin' })).toBe(
      `https://jaeger.example.com/trace/${TRACE_ID}?uiFind=`,
    );
  });

  it('makes no link without a template', () => {
    expect(traceLinkFor(undefined, { traceId: TRACE_ID })).toBeUndefined();
  });
});
