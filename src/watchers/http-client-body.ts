/**
 * A body that arrived as text, as the masker can read it.
 *
 * Masking works on field names, and a string has none: axios hands its
 * response interceptor the request body already serialised, so
 * `{"password":"…"}` reached storage as it was sent, the watcher's own
 * `sensitiveRequestParams` and the collector's terms both passing over it. A
 * JSON object or array, or a form, is read into its fields here; any other
 * text is kept as it came.
 */
export const readTextBody = (text: string, contentType: string | undefined): unknown => {
  if (contentType && /x-www-form-urlencoded/i.test(contentType)) {
    const fields: Record<string, string | string[]> = {};
    for (const [key, value] of new URLSearchParams(text)) {
      const existing = fields[key];
      fields[key] =
        existing === undefined
          ? value
          : [...(Array.isArray(existing) ? existing : [existing]), value];
    }
    return fields;
  }

  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === 'object') return parsed;
    } catch {
      // Not JSON after all: recorded as the text it is.
    }
  }

  return text;
};
