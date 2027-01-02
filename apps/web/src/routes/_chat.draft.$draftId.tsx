import { createFileRoute } from "@tanstack/react-router";
import { LazyThreadRouteView } from "../components/LazyThreadRouteView"; // SCIENT-FORK

// _chat owns ChatView; omitting component avoids fetching an empty code-split chunk on entry.
export const Route = createFileRoute("/_chat/draft/$draftId")({
  loader: LazyThreadRouteView.preload, // SCIENT-FORK
});
