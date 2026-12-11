const maxBytes = 8 * 1024 * 1024;

// Bound allocation *before* DOMParser. Accept the bare declaration emitted by
// FCP, but never an external or internal subset, entities or stylesheet PIs.
// Skip comments and CDATA atomically so angle brackets there cannot mask depth.
export function preflight(text: string, dialect: 'xmeml' | 'fcpxml' | 'PremiereData', invalid: () => never, limit: () => never) {
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) limit();
  let depth = 0, elements = 0, tokens = 0, attributes = 0;
  for (let i = text.indexOf('<'); i !== -1; i = text.indexOf('<', i)) {
    if (++tokens > 450000) limit();
    const close = text.startsWith('<!--', i) ? '-->' : text.startsWith('<![CDATA[', i) ? ']]>' : '';
    if (close) {
      i = text.indexOf(close, i + 1);
      if (i === -1) invalid();
      i += close.length;
      continue;
    }
    const start = i;
    let quote = '';
    while (++i < text.length) {
      const ch = text[i];
      if (ch === '<') invalid();
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      else if (ch === '=' && ++attributes > 200000) limit();
      else if (ch === 'x' && text.startsWith('xmlns', i) && /\s/.test(text[i - 1]) && /[:=\s]/.test(text[i + 5])) invalid();
    }
    if (i === text.length) invalid();
    const tag = text.slice(start, ++i);
    if (tag[1] === '!' || tag[1] === '?') {
      if (/^<!DOCTYPE\s+(xmeml|fcpxml)\s*>$/.exec(tag)?.[1] !== dialect && !(start === 0 && /^<\?xml\s/.test(tag))) invalid();
    } else if (tag[1] === '/') {
      if (--depth < 0) invalid();
    } else {
      if (++depth > 64 || ++elements > 200000) limit();
      if (tag.endsWith('/>')) depth--;
    }
  }
  if (depth !== 0) invalid();
}

export function children(parent?: Element, tag?: string) {
  const result: Element[] = [];
  for (let node = parent?.firstElementChild; node; node = node.nextElementSibling) {
    if (!tag || node.tagName === tag) result.push(node);
  }
  return result;
}
