import { ENTRY_PAYLOAD_SHAPES, headerOriginOf } from '../../../core/entry-payload-shapes';
import { createTermMatcher } from '../../../core/term-matcher';
import { GraphQLPayload } from '../../../types';

type HeaderCopies = Partial<Pick<GraphQLPayload, 'ip' | 'userAgent'>>;

/**
 * Masks a GraphQL payload's fields read from a header this watcher's own
 * `sensitiveHeaders` hides: `userAgent` under `user-agent`, `ip` under
 * `x-forwarded-for`, as `ENTRY_PAYLOAD_SHAPES.graphql` names them.
 *
 * The collector does the same for `security.dataMasking`'s terms, which it
 * knows; the watcher's are applied here, where its headers are masked, so a
 * header it hides is not stored in the clear beside them.
 */
export const createHeaderCopyMasker = (
  sensitiveHeaders: readonly string[],
  replacement: string,
): (<P extends HeaderCopies>(payload: P) => P) => {
  const hides = createTermMatcher(sensitiveHeaders);
  const keys = Object.entries(ENTRY_PAYLOAD_SHAPES.graphql).flatMap(([key, rule]) => {
    const origin = headerOriginOf(rule);
    return origin && hides(origin.header) ? [key as keyof HeaderCopies] : [];
  });

  return <P extends HeaderCopies>(payload: P): P => {
    const present = keys.filter((key) => payload[key] !== undefined);
    if (present.length === 0) return payload;

    const masked = { ...payload };
    for (const key of present) masked[key] = replacement as P[typeof key];
    return masked;
  };
};
