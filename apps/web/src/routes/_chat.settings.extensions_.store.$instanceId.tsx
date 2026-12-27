import { createFileRoute } from "@tanstack/react-router";
import { extensionQuerySearch } from "../scient/extensions/extensionsView";
import { ProviderStorePage } from "../scient/extensions/ProviderStorePages";
export const Route = createFileRoute("/_chat/settings/extensions_/store/$instanceId")({
  validateSearch: extensionQuerySearch,
  component: StoreRoute,
});
function StoreRoute() {
  return (
    <ProviderStorePage instanceId={Route.useParams().instanceId} query={Route.useSearch().q} />
  );
}
