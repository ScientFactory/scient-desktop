import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { AccountsPage } from "../scient/accounts/AccountsPage";
import { accountsSearch } from "../scient/accounts/accountsLink";

const SavedDetails = lazy(() => import("../scient/accounts/personalDetails/SavedDetails"));
function SettingsAccountsRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  if (search.personalDetails === "saved")
    return (
      <Suspense fallback={null}>
        <SavedDetails
          onBack={() => void navigate({ search: ({ personalDetails: _saved, ...rest }) => rest })}
        />
      </Suspense>
    );
  return <AccountsPage link={search} />;
}

export const Route = createFileRoute("/_chat/settings/accounts")({
  validateSearch: (raw) => ({
    ...accountsSearch(raw),
    ...(raw.personalDetails === "saved" ? { personalDetails: "saved" as const } : {}),
  }),
  component: SettingsAccountsRoute,
});
