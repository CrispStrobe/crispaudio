// Treat Final Cut's role (including any language subrole) as an opaque
// display string. Never infer a language, path or media identity from it.
export function validCaptionRole(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !!value.trim() &&
    !/[^\u0020-\u007e\u0080-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(value);
}
