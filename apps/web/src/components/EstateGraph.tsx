import { useState } from "react";
import { EDITS, type EditId, type EstateView, type GraphEdge, type GraphNode, viewEstate } from "../domain/estate.ts";
import { useLocale } from "../i18n/index.tsx";
import { SelectField, Verdict } from "./ui.tsx";

const BOX = { width: 212, height: 70, gapX: 76, gapY: 44, margin: 20 } as const;
const PREFIX = "open-trent-payments-";

/** `gateway` for a service, and the last part of a resource's name. */
const shortName = (id: string) => (id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id.split("/").slice(-1).join(""));

export function EstateGraph({ files }: { readonly files: Readonly<Record<string, string>> }) {
  const { t } = useLocale();
  const [edit, setEdit] = useState<EditId | "none">("none");
  const [chosen, setChosen] = useState(`${PREFIX}web`);
  const view = viewEstate(files, edit === "none" ? null : edit);
  const services = view.nodes.filter(({ summary }) => summary !== null);
  return (
    <div className="grid items-start gap-10 lg:grid-cols-2 lg:gap-14">
      <div className="min-w-0 lg:col-span-2">
        <Drawing view={view} />
        <ul className="sr-only">
          {view.edges.map(({ from, to }) => (
            <li key={`${from} ${to}`}>{t("graph.calls", { from: shortName(from), to: shortName(to) })}</li>
          ))}
        </ul>
      </div>
      <div className="min-w-0 space-y-6">
        <SelectField<EditId | "none">
          label={t("graph.edit")}
          value={edit}
          options={[{ value: "none", label: t("graph.edit.none") }, ...EDITS.map(({ id }) => ({ value: id, label: t(`graph.edit.${id}`) }))]}
          onPick={setEdit}
        />
        <Findings errors={view.errors} />
      </div>
      <div className="min-w-0 space-y-6">
        <SelectField label={t("graph.service")} value={chosen} options={services.map(({ id }) => ({ value: id, label: shortName(id) }))} onPick={setChosen} />
        <pre tabIndex={0} aria-label={t("graph.service")} lang="en-GB" className="whitespace-pre-wrap break-words rounded-2xl bg-sunken p-4 text-sm leading-relaxed">
          {services.find(({ id }) => id === chosen)?.summary}
        </pre>
      </div>
    </div>
  );
}

function Findings({ errors }: { readonly errors: EstateView["errors"] }) {
  const { t } = useLocale();
  if (errors.length === 0) return <Verdict tone="good" title={t("graph.clean")} />;
  return (
    <Verdict tone="bad" title={t("graph.broken")}>
      <ul className="space-y-4">
        {errors.map(({ slug, message, fix }) => (
          <li key={slug + message} className="text-sm">
            <p className="font-mono font-semibold text-ink">{slug}</p>
            <p lang="en-GB" className="mt-1 break-words">
              {message}
            </p>
            <p className="mt-1">
              {t("graph.fix")}: <span lang="en-GB">{fix}</span>
            </p>
          </li>
        ))}
      </ul>
    </Verdict>
  );
}

function Drawing({ view: { nodes, edges } }: { readonly view: EstateView }) {
  const { t } = useLocale();
  const columns = Math.max(...nodes.map(({ column }) => column)) + 1;
  const rowsIn = (column: number) => nodes.filter((node) => node.column === column).length;
  const rows = Math.max(...nodes.map(({ column }) => rowsIn(column)));
  const pitch = BOX.height + BOX.gapY;
  const place = ({ column, row }: GraphNode) => ({
    x: BOX.margin + column * (BOX.width + BOX.gapX),
    // Each column is centred, so a call that skips a column passes between its boxes.
    y: BOX.margin + BOX.gapY + ((rows - rowsIn(column)) * pitch) / 2 + row * pitch,
  });
  const spots = new Map(nodes.map((node) => [node.id, place(node)]));
  const width = 2 * BOX.margin + columns * (BOX.width + BOX.gapX) - BOX.gapX;
  const height = 2 * BOX.margin + BOX.gapY + rows * pitch;
  const lines = new Map<string, GraphEdge>();
  for (const edge of edges) {
    const key = `${edge.from} ${edge.to}`;
    if (edge.isForbidden || !lines.has(key)) lines.set(key, edge);
  }
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("graph.figure")}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t("graph.figure")} className="w-full min-w-[58rem]">
        <defs>
          {[false, true].map((isForbidden) => (
            <marker key={String(isForbidden)} id={isForbidden ? "arrow-forbidden" : "arrow"} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0 1 10 5 0 9Z" className={isForbidden ? "fill-danger" : "fill-ink-2"} />
            </marker>
          ))}
        </defs>
        {[...lines].map(([key, { from, to, isForbidden }]) => (
          <path
            key={key}
            d={curve(spots.get(from)!, spots.get(to)!)}
            fill="none"
            markerEnd={`url(#${isForbidden ? "arrow-forbidden" : "arrow"})`}
            className={isForbidden ? "stroke-danger" : "stroke-ink-2"}
            strokeWidth={isForbidden ? 3 : 1.75}
            strokeDasharray={isForbidden ? "7 5" : undefined}
          />
        ))}
        {nodes.map((node) => {
          const { x, y } = place(node);
          return (
            <g key={node.id} transform={`translate(${x} ${y})`}>
              <rect
                width={BOX.width}
                height={BOX.height}
                rx={node.archetype === null ? BOX.height / 2 : 12}
                strokeWidth={node.hasError ? 3 : 1.5}
                className={`${node.archetype === null ? "fill-sunken" : "fill-raised"} ${node.hasError ? "stroke-danger" : "stroke-field"}`}
              />
              <text x={BOX.width / 2} y="31" textAnchor="middle" className="fill-ink font-mono text-[16px] font-semibold">
                {shortName(node.id)}
              </text>
              <text x={BOX.width / 2} y="53" textAnchor="middle" className="fill-ink-2 text-[13px]">
                {node.archetype ?? t("graph.resource")}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

interface Spot {
  readonly x: number;
  readonly y: number;
}

/** Side to side for neighbours; over the top when the straight way would cross a box. */
function curve(from: Spot, to: Spot): string {
  const half = BOX.height / 2;
  if (Math.abs(to.x - from.x) > BOX.width + BOX.gapX) {
    const top = Math.min(from.y, to.y) - BOX.gapY;
    const [startX, endX] = [from.x + BOX.width / 2, to.x + BOX.width / 2];
    return `M${startX} ${from.y}C${startX} ${top} ${endX} ${top} ${endX} ${to.y}`;
  }
  const isForward = to.x > from.x;
  const startX = isForward ? from.x + BOX.width : from.x;
  const endX = isForward ? to.x : to.x + BOX.width;
  const middle = (startX + endX) / 2;
  return `M${startX} ${from.y + half}C${middle} ${from.y + half} ${middle} ${to.y + half} ${endX} ${to.y + half}`;
}
