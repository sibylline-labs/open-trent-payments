import { Result } from "effect";
import { type BacsError, bacsError } from "./errors.ts";

export interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: ReadonlyArray<XmlElement>;
  /** Character data directly inside this element, trimmed. */
  readonly text: string;
}

interface OpenElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: XmlElement[];
  text: string;
}

const MAX_CHARACTERS = 32 * 1024 * 1024;
const MAX_DEPTH = 32;
const NAME = "[A-Za-z_][\\w.:-]*";
const ATTRIBUTE = `\\s+(${NAME})\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`;
const PREDEFINED: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

const malformed = (message: string) => Result.fail(bacsError("xml-malformed", message));

/**
 * A strict reader for the XML that Bacs reports use, since Workers have no
 * `DOMParser`. Document types are refused, so entities can only be the built-in ones.
 */
export function parseXml(source: string): Result.Result<XmlElement, BacsError> {
  return Result.gen(function* () {
    if (source.length > MAX_CHARACTERS) {
      return yield* Result.fail(bacsError("report-too-large", "The report passes the size limit"));
    }
    const startTag = new RegExp(`<(${NAME})((?:${ATTRIBUTE})*)\\s*(/?)>`, "y");
    const endTag = new RegExp(`</(${NAME})\\s*>`, "y");
    const open: OpenElement[] = [];
    let root: XmlElement | undefined;

    const close = (element: OpenElement) => {
      const closed: XmlElement = { ...element, text: element.text.trim() };
      const parent = open.at(-1);
      if (parent) parent.children.push(closed);
      else root = closed;
    };
    /** Skips to just past `terminator`, or returns -1 when it never comes. */
    const past = (terminator: string, from: number) => {
      const end = source.indexOf(terminator, from);
      return end === -1 ? -1 : end + terminator.length;
    };

    let index = source.startsWith("\uFEFF") ? 1 : 0;
    while (index < source.length) {
      const next = source.indexOf("<", index);
      const text = source.slice(index, next === -1 ? source.length : next);
      const parent = open.at(-1);
      if (parent) parent.text += yield* decodeEntities(text);
      else if (text.trim() !== "") return yield* malformed("Text outside the root element");
      if (next === -1) break;

      index = next;
      if (source.startsWith("<?", index)) {
        index = past("?>", index);
      } else if (source.startsWith("<!--", index)) {
        index = past("-->", index + 4);
      } else if (source.startsWith("<![CDATA[", index) && parent) {
        const end = past("]]>", index);
        if (end !== -1) parent.text += source.slice(index + 9, end - 3);
        index = end;
      } else if (source.startsWith("</", index)) {
        endTag.lastIndex = index;
        const match = endTag.exec(source);
        const element = open.pop();
        if (!match || element?.name !== match[1]) return yield* malformed("An end tag does not match");
        close(element!);
        index = endTag.lastIndex;
      } else {
        startTag.lastIndex = index;
        const match = startTag.exec(source);
        if (!match) return yield* malformed("Unreadable tag, or a document type");
        if (root || open.length >= MAX_DEPTH) return yield* malformed("A second root element, or nested too deeply");
        const element = { name: match[1]!, attributes: yield* readAttributes(match[2]!), children: [], text: "" };
        if (match.at(-1) === "/") close(element);
        else open.push(element);
        index = startTag.lastIndex;
      }
      if (index === -1) return yield* malformed("An unterminated comment, instruction or CDATA section");
    }
    if (!root || open.length > 0) return yield* malformed("The document is incomplete");
    return root;
  });
}

function readAttributes(source: string): Result.Result<ReadonlyMap<string, string>, BacsError> {
  return Result.gen(function* () {
    const attributes = new Map<string, string>();
    for (const [, name, double, single] of source.matchAll(new RegExp(ATTRIBUTE, "g"))) {
      if (attributes.has(name!)) return yield* malformed("A repeated attribute");
      attributes.set(name!, yield* decodeEntities(double ?? single ?? ""));
    }
    return attributes;
  });
}

function decodeEntities(text: string): Result.Result<string, BacsError> {
  if (!text.includes("&")) return Result.succeed(text);
  let known = true;
  const decoded = text.replace(/&(?:#(\d{1,7})|#x([\da-fA-F]{1,6})|(\w+));|&/g, (_, decimal, hex, name) => {
    const codePoint = decimal ? Number(decimal) : hex ? Number.parseInt(hex, 16) : undefined;
    const character =
      codePoint === undefined
        ? PREDEFINED.get(name as string)
        : codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : undefined;
    if (character === undefined) known = false;
    return character ?? "";
  });
  return known ? Result.succeed(decoded) : malformed("An unknown entity");
}

/** Every element called `name` in the document, in document order, the root included. */
export function descendants(root: XmlElement, name: string): ReadonlyArray<XmlElement> {
  const own = root.name === name ? [root] : [];
  return [...own, ...root.children.flatMap((child) => descendants(child, name))];
}

export function childOf(element: XmlElement, name: string): XmlElement | undefined {
  return element.children.find((child) => child.name === name);
}
