/**
 * A small strict reader for the XML that Bacs reports use: elements, attributes and text. It answers
 * `null` for anything else, document type declarations and custom entities included.
 */
export interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: ReadonlyArray<XmlElement>;
  readonly text: string;
}

interface OpenElement extends XmlElement {
  readonly children: Array<XmlElement>;
  text: string;
}

const MAX_DEPTH = 32;
const TAG = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const ATTRIBUTE = /([\w.:-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;
const PROLOGUE = /^\uFEFF?\s*(?:<\?xml\s[^?<>]*\?>)?/;
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** `null` when the text holds an entity outside the five XML defines. */
function unescape(text: string): string | null {
  let known = true;
  const plain = text.replace(/&([^;&]*);?/g, (match, name: string) => {
    const value = match.endsWith(";") ? ENTITIES[name] : undefined;
    if (value === undefined) known = false;
    return value ?? "";
  });
  return known ? plain : null;
}

function readAttributes(source: string): ReadonlyMap<string, string> | null {
  const attributes = new Map<string, string>();
  for (const [, name = "", double, single] of source.matchAll(ATTRIBUTE)) {
    const value = unescape(double ?? single ?? "");
    if (value === null || attributes.has(name)) return null;
    attributes.set(name, value);
  }
  return attributes;
}

export function parseXml(source: string): XmlElement | null {
  const open: Array<OpenElement> = [];
  let root: XmlElement | null = null;
  let at = PROLOGUE.exec(source)?.[0].length ?? 0;

  while (at < source.length) {
    if (source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at + 4);
      if (end < 0) return null;
      at = end + 3;
      continue;
    }
    const parent = open.at(-1);
    if (source[at] !== "<") {
      const next = source.indexOf("<", at);
      const end = next < 0 ? source.length : next;
      const text = unescape(source.slice(at, end));
      if (text === null || (parent === undefined && text.trim() !== "")) return null;
      if (parent !== undefined) parent.text += text;
      at = end;
      continue;
    }
    TAG.lastIndex = at;
    const [tag = "", closing, name = "", attributeText = "", selfClosing] = TAG.exec(source) ?? [];
    if (tag === "") return null;
    at += tag.length;
    if (closing) {
      if (parent?.name !== name || attributeText !== "" || selfClosing) return null;
      open.pop();
      continue;
    }
    const attributes = readAttributes(attributeText);
    if (attributes === null || (parent === undefined && root !== null) || open.length >= MAX_DEPTH) return null;
    const element: OpenElement = { name, attributes, children: [], text: "" };
    if (parent === undefined) root = element;
    else parent.children.push(element);
    if (!selfClosing) open.push(element);
  }
  return open.length === 0 ? root : null;
}

/** Every element of that name below `from`, in document order. */
export function findAll(from: XmlElement, name: string): ReadonlyArray<XmlElement> {
  return from.children.flatMap((child) => [...(child.name === name ? [child] : []), ...findAll(child, name)]);
}

export function childText(from: XmlElement, name: string): string | undefined {
  return from.children.find((child) => child.name === name)?.text.trim();
}
