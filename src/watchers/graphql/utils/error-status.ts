import { describeThrown } from '../../thrown-value';

/** The GraphQL error code an error carries in `extensions.code`, if any. */
export const errorCode = (error: unknown): string | undefined => {
  const code = (error as { extensions?: { code?: unknown } } | undefined)?.extensions?.code;
  return typeof code === 'string' && code !== '' ? code : undefined;
};

/** The statuses Apollo answers its own error codes with. */
const CODE_STATUS: Record<string, number> = {
  GRAPHQL_PARSE_FAILED: 400,
  GRAPHQL_VALIDATION_FAILED: 400,
  BAD_USER_INPUT: 400,
  BAD_REQUEST: 400,
  PERSISTED_QUERY_NOT_FOUND: 400,
  PERSISTED_QUERY_NOT_SUPPORTED: 400,
  OPERATION_RESOLUTION_FAILURE: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INTERNAL_SERVER_ERROR: 500,
};

const isStatus = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599;

/**
 * The status a GraphQL error stands for.
 *
 * A GraphQL response is a 200 however its fields failed, so the status of a
 * resolver's error, or of a subscription that failed after it started, is not
 * on the wire. The error says which it was: `extensions.http.status` where it
 * names one, an HttpException's status — on the error, or on what the
 * resolver threw, `original` — then its `extensions.code`, and 500 when it
 * carries nothing. Every one of those used to read as a server failure, so a
 * client's refusal (`FORBIDDEN`, an expired token) was kept by
 * `failures-only` and posted to the failures webhook as one.
 */
export const graphqlErrorStatus = (
  error: unknown,
  original: unknown = (error as { originalError?: unknown } | undefined)?.originalError,
): number => {
  const extensions = (error as { extensions?: { http?: { status?: unknown } } } | undefined)
    ?.extensions;
  if (isStatus(extensions?.http?.status)) return extensions.http.status;

  for (const candidate of [error, original]) {
    if (candidate === undefined) continue;
    const thrown = describeThrown(candidate);
    if (isStatus(thrown.status)) return thrown.status;
  }

  const code = errorCode(error) ?? errorCode(original);
  return (code && CODE_STATUS[code]) || 500;
};
