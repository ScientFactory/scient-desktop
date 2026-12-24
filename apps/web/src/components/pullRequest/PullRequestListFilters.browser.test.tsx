import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestActor,
  PullRequestLabel,
  PullRequestListFilters,
} from "@t3tools/contracts/pullRequest";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const harness = vi.hoisted(() => ({
  hosted: {
    labels: [] as PullRequestLabel[],
    authors: [] as PullRequestActor[],
    truncated: false,
    error: null as string | null,
    isPending: false,
  },
  filters: null as PullRequestListFilters | null,
}));
vi.mock("~/state/pullRequests", () => ({ usePullRequestFilterOptions: () => harness.hosted }));
// The debounce is covered by its owner; these cases exercise settled picker results and admission.
vi.mock("~/state/queries", () => ({ useDebouncedValue: (value: string) => value }));

import { PullRequestFiltersMenu } from "./PullRequestListFilters";

function setup() {
  harness.hosted = { labels: [], authors: [], truncated: false, error: null, isPending: false };
  harness.filters = null;
}
const NO_FILTERS: PullRequestListFilters = {};
const LABEL_OPTIONS = [
  ...Array.from({ length: 11 }, (_, index) => `label-${index}`),
  "size:S",
  "size:XS",
].map((name) => ({ name, color: null, count: 0 }));

function Fixture({ initial = NO_FILTERS }: { readonly initial?: PullRequestListFilters }) {
  const [filters, setFilters] = useState(initial);
  return (
    <PullRequestFiltersMenu
      state="open"
      stateOptions={[]}
      onState={() => {}}
      involvement="all"
      involvementOptions={[]}
      onInvolvement={() => {}}
      filters={filters}
      onFilters={(next) => {
        harness.filters = next;
        setFilters(next);
      }}
      labelOptions={LABEL_OPTIONS}
      optionScope={[{ environmentId: EnvironmentId.make("picker-fixture"), input: {} }]}
      host={undefined}
      hostOptions={[]}
      onHost={() => {}}
      server={undefined}
      serverOptions={[]}
      onServer={() => {}}
      projects={[]}
      projectId={undefined}
      projectEnvironmentId={undefined}
      unavailable={new Map()}
      onProject={() => {}}
    />
  );
}

it("counts label groups and keeps an OR group's alternatives through each edit", async () => {
  setup();
  const singletons = Array.from({ length: 8 }, (_, index) => [`label-${index}`]);
  // One OR pair and eight single labels: nine groups holding ten names.
  await using screen = await render(
    <Fixture initial={{ labels: [["size:S", "size:XS"], ...singletons] }} />,
  );
  await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: /^Labels/ }));
  const tenth = screen.getByRole("menuitemcheckbox", { name: "label-8" });
  const extra = screen.getByRole("menuitemcheckbox", { name: "label-9" });
  await expect.element(tenth).not.toHaveAttribute("aria-disabled", "true");
  await userEvent.click(tenth);
  expect(harness.filters?.labels).toEqual([["size:S", "size:XS"], ...singletons, ["label-8"]]);
  await expect.element(extra).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "size:XS" }));
  expect(harness.filters?.labels).toEqual([["size:S"], ...singletons, ["label-8"]]);
  await expect.element(extra).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "size:S" }));
  await expect.element(extra).not.toHaveAttribute("aria-disabled", "true");
  await userEvent.click(extra);
  expect(harness.filters?.labels).toEqual([...singletons, ["label-8"], ["label-9"]]);
});
