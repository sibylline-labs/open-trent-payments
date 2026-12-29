/** The architecture graph, read and judged by Pragma from the repository's own `pragma.ts` files. */
import { inspectV2, parseV2Workspace, verifyVirtualRepo, type VirtualRepo } from "@sibylline-labs/pragma/browser";

/** Changes a careless pull request could make. Pragma has to refuse each one. */
export const EDITS = [
  {
    id: "skip-gateway",
    path: "apps/web/pragma.ts",
    from: "clients: {",
    to: 'clients: {\n    collections: defineClient({ to: "srn:door:open-trent-payments-collections/collect", via: "binding" }),',
  },
  { id: "no-mandate", path: "apps/collections/pragma.ts", from: /\s+mandateScope: \{[^}]*\},/, to: "" },
  { id: "retry-payment", path: "apps/collections/pragma.ts", from: "maxRetries: 0", to: "maxRetries: 3" },
  {
    id: "skip-queue",
    path: "apps/bacs-ingest/pragma.ts",
    from: /to: "srn:res:cloudflare\/queue\/collection-returns",\s+via: "queue:push"/,
    to: 'to: "srn:door:open-trent-payments-collections/returns",\n      via: "binding"',
  },
] as const;
export type EditId = (typeof EDITS)[number]["id"];

export interface GraphNode {
  readonly id: string;
  /** Null for a queue or an outside service. */
  readonly archetype: string | null;
  readonly column: number;
  readonly row: number;
  readonly hasError: boolean;
  /** What `pragma inspect` prints for a service. */
  readonly summary: string | null;
}

export interface GraphEdge {
  readonly from: string;
  readonly to: string;
  readonly isForbidden: boolean;
}

export interface EstateFinding {
  readonly slug: string;
  readonly service: string;
  readonly message: string;
  readonly fix: string;
}

export interface EstateView {
  readonly nodes: ReadonlyArray<GraphNode>;
  readonly edges: ReadonlyArray<GraphEdge>;
  readonly errors: ReadonlyArray<EstateFinding>;
}

/** Applies one edit. An edit whose text is gone would show a boundary holding that was never tested. */
function edited(repo: VirtualRepo, id: EditId): VirtualRepo {
  const edit = EDITS.find((candidate) => candidate.id === id)!;
  const source = repo[edit.path];
  const changed = source?.replace(edit.from, edit.to);
  if (changed === undefined || changed === source) throw new Error(`The edit "${id}" no longer applies`);
  return { ...repo, [edit.path]: changed };
}

/** The service a door belongs to, or the resource itself. */
const targetOf = (srn: string) => /^srn:door:([^/]+)\//.exec(srn)?.[1] ?? srn.replace(/^srn:res:/, "");

export function viewEstate(files: VirtualRepo, edit: EditId | null): EstateView {
  const repo = edit === null ? files : edited(files, edit);
  const workspace = parseV2Workspace(repo);
  const { errors } = verifyVirtualRepo(repo);
  const edges = workspace.services.flatMap((service) =>
    service.clients.map(
      (client): GraphEdge => ({
        from: service.name,
        to: targetOf(client.to),
        isForbidden: errors.some((error) => error.service === service.name && (error.symbol === client.key || error.symbol === client.to)),
      }),
    ),
  );
  const services = new Map(workspace.services.map((service) => [service.name, service]));
  const ids = [...new Set([...services.keys(), ...edges.map(({ to }) => to)])];
  // Laid out by the boundaries as committed, so an edit moves no box.
  const columns = columnsOf(ids, edit === null ? edges : viewEstate(files, null).edges);
  const filled = new Map<number, number>();
  const nodes = ids.map((id): GraphNode => {
    const column = columns.get(id) ?? 0;
    const row = filled.get(column) ?? 0;
    filled.set(column, row + 1);
    const service = services.get(id);
    return {
      id,
      archetype: service ? (service.archetypeRef?.name ?? "") : null,
      column,
      row,
      hasError: errors.some((error) => error.service === id),
      summary: service ? inspectV2(workspace, id) : null,
    };
  });
  return { nodes, edges, errors };
}

/** Each box one column right of its furthest caller. The passes are counted, so a call cycle still ends. */
function columnsOf(ids: ReadonlyArray<string>, edges: ReadonlyArray<GraphEdge>): ReadonlyMap<string, number> {
  const columns = new Map(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    for (const { from, to } of edges) columns.set(to, Math.max(columns.get(to) ?? 0, (columns.get(from) ?? 0) + 1));
  }
  return columns;
}
