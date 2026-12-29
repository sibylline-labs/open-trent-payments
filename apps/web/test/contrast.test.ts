import { expect, test } from "bun:test";

type Rgb = readonly [number, number, number];
const css = await Bun.file(new URL("../src/styles/app.css", import.meta.url)).text();

/** The `--color-*` tokens declared in one block of `app.css`. */
function tokensOf(selector: string): ReadonlyMap<string, string> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf("\n}", start));
  return new Map([...block.matchAll(/--color-([\w-]+): ([^;]+);/g)].map(([, name, value]) => [name!, value!]));
}

/** A token's colour as it lands on `under`, which shows through any transparency. */
function paint(value: string, under: Rgb): Rgb {
  const hex = /^#(..)(..)(..)$/.exec(value);
  if (hex) return [1, 2, 3].map((i) => Number.parseInt(hex[i]!, 16)) as unknown as Rgb;
  const [r, g, b, alpha] = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(value)!.slice(1).map(Number);
  return [r!, g!, b!].map((channel, i) => channel * alpha! + under[i]! * (1 - alpha!)) as unknown as Rgb;
}

function luminance(colour: Rgb): number {
  const [r, g, b] = colour.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function ratio(front: string, back: string): number {
  const under = paint(back, [255, 255, 255]);
  const [light, dark] = [luminance(paint(front, under)), luminance(under)].toSorted((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

const REGISTERS = ["@theme", ".reg-paper", ".reg-teal", ".reg-night"].map((name) => [name, tokensOf(name)] as const);

// admits: algorithmic: a changed token can drop any one of these pairs below WCAG 2.2 AA with nothing looking broken
test("every register keeps its text, controls and focus ring readable", () => {
  const failures: string[] = [];
  const check = (where: string, front: string, back: string, least: number) => {
    const found = ratio(front, back);
    if (!(found >= least)) failures.push(`${where} ${front} on ${back}: ${found.toFixed(2)} under ${least}`);
  };
  for (const [name, tokens] of REGISTERS) {
    for (const surface of ["ground", "raised", "sunken"]) {
      const back = tokens.get(surface)!;
      for (const role of ["ink", "ink-2", "accent", "danger"]) check(`${name} ${role}`, tokens.get(role)!, back, 4.5);
      check(`${name} field`, tokens.get("field")!, back, 3);
    }
  }
  const theme = REGISTERS[0]![1];
  // Buttons, the calendar's debit day and chosen fields put ink on lime. The Guarantee sits on bone.
  check("on lime", "#0a0a0a", theme.get("lime")!, 4.5);
  for (const role of ["ink", "ink-2"]) check(`bone ${role}`, theme.get(role)!, theme.get("bone")!, 4.5);
  expect(failures).toEqual([]);
});
