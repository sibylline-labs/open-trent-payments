import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { createIsomorphicFn, getGlobalStartContext } from "@tanstack/react-start";
import { routeTree } from "./routeTree.gen.ts";

/** What `src/index.ts` passes with each page request. */
export interface PageContext {
  readonly nonce: string;
}

const readNonce = createIsomorphicFn()
  // The registered type depends on this router, so it cannot be inferred here.
  .server(() => (getGlobalStartContext() as PageContext | undefined)?.nonce)
  .client(() => undefined);

export function getRouter() {
  const nonce = readNonce();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: 60_000, retry: false, refetchOnWindowFocus: false } },
  });
  return createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    ...(nonce !== undefined && { ssr: { nonce } }),
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
