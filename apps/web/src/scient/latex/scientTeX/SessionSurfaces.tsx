import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { SurfaceConnection, WorkspaceSurfaces } from "./view";

// Attach before the editor's first layout effect. Waiting for a second React
// render here would leave focus and range listeners bound to a detached tree.
function destination(name: keyof WorkspaceSurfaces) {
  const element = document.createElement("div");
  element.dataset.scientSurface = name;
  if (name !== "document") element.style.display = "contents";
  const connect: SurfaceConnection = (host) => {
    if (!host) return;
    host.append(element);
    return () => {
      if (element.parentNode === host) element.remove();
    };
  };
  return { element, connect };
}

export function useWorkspaceSurfaces() {
  return useState(() => {
    const paper = destination("document");
    const tools = destination("tools");
    const references = destination("references");
    const status = destination("status");
    return {
      bind: {
        document: paper.connect,
        tools: tools.connect,
        references: references.connect,
        status: status.connect,
      },
      hosts: {
        document: paper.element,
        tools: tools.element,
        references: references.element,
        status: status.element,
      },
    };
  })[0];
}

export function SessionSurfaces({
  connections: { hosts },
  content,
}: {
  connections: ReturnType<typeof useWorkspaceSurfaces>;
  content: Omit<Record<keyof WorkspaceSurfaces, ReactNode>, "document"> & {
    document?: ReactNode;
  };
}) {
  return (
    <>
      {content.document != null ? createPortal(content.document, hosts.document, "document") : null}
      {createPortal(content.tools, hosts.tools, "tools")}
      {createPortal(content.references, hosts.references, "references")}
      {createPortal(content.status, hosts.status, "status")}
    </>
  );
}
