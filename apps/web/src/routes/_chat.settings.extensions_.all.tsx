import { createFileRoute } from "@tanstack/react-router";

import { AllServersPage } from "../scient/extensions/DiscoverPages";
import { extensionQuerySearch } from "../scient/extensions/extensionsView";

export const Route = createFileRoute("/_chat/settings/extensions_/all")({
  validateSearch: extensionQuerySearch,
  component: AllServersRoute,
});
function AllServersRoute() {
  return <AllServersPage query={Route.useSearch().q} />;
}
