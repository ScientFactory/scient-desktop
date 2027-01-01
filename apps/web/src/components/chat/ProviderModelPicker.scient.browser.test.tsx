import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render as renderUi } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";
const favoritesAtom = Atom.make<
  ReadonlyArray<{
    provider: ProviderInstanceId;
    model: string;
  }>
>([]).pipe(Atom.keepAlive);
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentModelPreferences: () => ({
    favorites: useAtomValue(favoritesAtom),
    providerModelPreferences: {},
  }),
  useToggleEnvironmentModelFavorite: () => {
    const setFavorites = useAtomSet(favoritesAtom);
    return async (provider: ProviderInstanceId, model: string) => {
      setFavorites((favorites) =>
        favorites.filter((favorite) => favorite.provider !== provider || favorite.model !== model),
      );
    };
  },
}));
function providerEntry(instanceId: string, driver: string) {
  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
    },
    checkedAt: "2026-08-28T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
  return deriveProviderInstanceEntries([provider])[0]!;
}

describe("ProviderModelPicker", () => {
  // A short name that starts with a number ("6 Luna" for GPT-6 Luna, "GPT" shown by the logo)
  // keeps its order in a right-to-left interface: the number stays before the word.
  it("keeps a model name that starts with a number in order right to left", async () => {
    const instanceId = ProviderInstanceId.make("codex");
    document.documentElement.dir = "rtl";
    try {
      await using screen = await renderUi(
        <ProviderModelPicker
          environmentId={null}
          activeInstanceId={instanceId}
          model="gpt-6-luna"
          lockedProvider={null}
          instanceEntries={[providerEntry("codex", "codex")]}
          modelOptionsByInstance={
            new Map([
              [instanceId, [{ slug: "gpt-6-luna", name: "GPT-6 Luna", shortName: "6 Luna" }]],
            ])
          }
          onInstanceModelChange={() => {}}
        />,
      );
      const label = screen.container.querySelector("[data-chat-provider-model-picker-label]")!;
      const text = label.firstChild!;
      expect(text.textContent).toBe("6 Luna");
      const rangeLeft = (start: number, end: number) => {
        const range = document.createRange();
        range.setStart(text, start);
        range.setEnd(text, end);
        return range.getBoundingClientRect().left;
      };
      expect(rangeLeft(0, 1)).toBeLessThan(rangeLeft(2, 6));
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });
});
