import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { AccountsPage } from "../scient/accounts/AccountsPage";
import { accountsSearch } from "../scient/accounts/accountsLink";

const PersonalDetails = import.meta.env.DEV
  ? lazy(() => import("../scient/accounts/personalDetails/PersonalDetails"))
  : null;

function SettingsAccountsRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  if (PersonalDetails && search.personalDetails === "demo") {
    return (
      <Suspense fallback={null}>
        <PersonalDetails
          onBack={() => void navigate({ search: ({ personalDetails: _demo, ...rest }) => rest })}
        />
      </Suspense>
    );
  }
  return <AccountsPage link={search} />;
}

export const Route = createFileRoute("/_chat/settings/accounts")({
  validateSearch: (raw) => ({
    ...accountsSearch(raw),
    ...(import.meta.env.DEV && raw.personalDetails === "demo"
      ? { personalDetails: "demo" as const }
      : {}),
  }),
  component: SettingsAccountsRoute,
});
