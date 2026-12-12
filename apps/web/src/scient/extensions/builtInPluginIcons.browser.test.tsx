import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { pluginGlyph } from "./builtInPluginIcons";
import { ExtensionIcon } from "./ExtensionRow";

it("loads distinct local artwork for built-ins while bundles keep their own identity", async () => {
  const ids = [
    "scient.sources",
    "scient.documents",
    "scient.overleaf",
    "scient.compute",
    "scient.browser-devices",
    "scient.pull-requests",
  ];
  await using screen = await render(
    <>
      {ids.map((pluginId) => (
        <ExtensionIcon
          key={pluginId}
          name={pluginId}
          glyph={pluginGlyph({ pluginId, origin: "built-in" })}
        />
      ))}
      <ExtensionIcon
        name="Future tool"
        glyph={pluginGlyph({ pluginId: "scient.future", origin: "built-in" })}
      />
    </>,
  );
  const images = [...screen.container.querySelectorAll("img")];
  await Promise.all(images.map((image) => image.decode()));
  expect(new Set(images.map((image) => image.src)).size).toBe(ids.length);
  expect(screen.container.querySelectorAll('[data-extension-icon="glyph"]')).toHaveLength(1);
  expect(pluginGlyph({ pluginId: "scient.sources", origin: "bundle" })).toBeUndefined();
});
