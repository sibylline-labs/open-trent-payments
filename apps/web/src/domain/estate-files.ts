/** The `pragma.ts` files, taken from the repository when the site is built, so the graph cannot drift. */
const files = import.meta.glob<string>(["../../../../pragma.ts", "../../../*/pragma.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** This file's folder from the repository's root, which the paths above are relative to. */
const HERE = "https://repository/apps/web/src/domain/";

export const ESTATE_FILES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(files).map(([path, source]) => [new URL(path, HERE).pathname.slice(1), source]),
);
