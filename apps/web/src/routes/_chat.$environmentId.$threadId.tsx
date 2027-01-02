import { createFileRoute } from "@tanstack/react-router";
import { loadThreadRouteView } from "../components/LazyThreadRouteView"; // SCIENT-FORK

// _chat owns ChatView; omitting component avoids fetching an empty code-split chunk on entry.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  loader: loadThreadRouteView, // SCIENT-FORK
});
