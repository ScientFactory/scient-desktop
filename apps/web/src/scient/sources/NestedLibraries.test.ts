import { expect, it } from "vite-plus/test";

import { branches, libraryTarget, pathPrefixIn, projectTree } from "./NestedLibraries";

const node = (id: string, parent: string, root: string, projectId?: string) => ({
  id,
  parent,
  root,
  name: id,
  sourceIds: [],
  ...(projectId ? { projectId } : {}),
});

it("opens a list in the project that owns it, also from a view that names lists by path", () => {
  const nodes = [
    node(".", ".", "/lab"),
    node("course", ".", "/lab/course-store"),
    node("thesis", ".", "/lab/thesis", "p-thesis"),
    node("methods", "thesis", "/lab/thesis/methods-store", "p-thesis"),
    node("appendix", "thesis", "/lab/thesis/appendix", "p-appendix"),
  ];
  const at = { owner: "/lab", title: "Lab", root: "/lab" };
  const grouped = branches(nodes, ".").map((entry) => ({ ...entry.node, name: entry.path }));
  const open = (id: string) =>
    libraryTarget(
      nodes,
      grouped.find((entry) => entry.id === id)!,
      at,
    );
  expect(open("course")).toEqual({ owner: "/lab", title: "Lab", root: "/lab/course-store" });
  expect(open("methods")).toEqual({
    owner: "/lab/thesis",
    title: "thesis",
    root: "/lab/thesis/methods-store",
  });
  expect(open("appendix")).toEqual({
    owner: "/lab/thesis/appendix",
    title: "appendix",
    root: "/lab/thesis/appendix",
  });
});

it("lists projects under the ones that hold them and never by a shared name prefix", () => {
  const tree = projectTree(
    ["/home/lab/thesis", "/home/lab-two", "/home/lab", "/home/lab/thesis/appendix"].map(
      (workspaceRoot) => ({ workspaceRoot }),
    ),
  );
  expect(tree.map(({ project, depth }) => [depth, project.workspaceRoot])).toEqual([
    [0, "/home/lab-two"],
    [0, "/home/lab"],
    [1, "/home/lab/thesis"],
    [2, "/home/lab/thesis/appendix"],
  ]);
});

it("keeps what is inside a folder registered twice", () => {
  const tree = projectTree(
    ["/lab", "/lab/", "/lab/child"].map((workspaceRoot) => ({ workspaceRoot })),
  );
  expect(tree.map(({ project, depth }) => [depth, project.workspaceRoot])).toEqual([
    [0, "/lab"],
    [1, "/lab/child"],
    [0, "/lab/"],
  ]);
});

it("opens a project's file from the workspace that holds it, and from no other", () => {
  expect(pathPrefixIn("/lab", "/lab")).toBe("");
  expect(pathPrefixIn("/lab/", "/lab/life/thesis")).toBe("life/thesis/");
  expect(pathPrefixIn("C:\\Lab", "c:\\lab\\Life\\thesis")).toBe("Life/thesis/");
  expect(pathPrefixIn("/lab", "/lab-two")).toBeNull();
  expect(pathPrefixIn("/lab/thesis", "/lab")).toBeNull();
});
