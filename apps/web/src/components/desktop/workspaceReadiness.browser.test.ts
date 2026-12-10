import { describe, expect, it } from "vite-plus/test";
import { observeWorkspaceInteraction } from "./workspaceReadiness";

const PROJECT_ID = "project-restored";

function mountWorkspace() {
  const root = document.createElement("div");
  root.innerHTML = `
    <header>
      <button type="button" data-workspace-project-id="${PROJECT_ID}">
        <span>restart-qualification-project</span>
      </button>
    </header>
    <main><div data-testid="composer-editor" contenteditable="true">Ask anything</div></main>`;
  document.body.append(root);
  const control = root.querySelector("button")!;
  const composer = root.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
  return {
    root,
    control,
    composer,
    [Symbol.dispose]() {
      document.body.inert = false;
      root.remove();
    },
  };
}

const observe = (projectId: string | null = PROJECT_ID) =>
  observeWorkspaceInteraction(document, projectId);

describe("observeWorkspaceInteraction", () => {
  it("finds the restored project's control and the composer in an unlocked window", () => {
    using _workspace = mountWorkspace();
    expect(observe()).toEqual({
      projectControlsVisible: true,
      composerUsable: true,
      windowUnlocked: true,
    });
  });

  it("reports a window still locked for the restart as unusable", () => {
    using _workspace = mountWorkspace();
    document.body.inert = true;
    expect(observe()).toEqual({
      projectControlsVisible: false,
      composerUsable: false,
      windowUnlocked: false,
    });
  });
});
