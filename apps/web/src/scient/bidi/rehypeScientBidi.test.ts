import { describe, expect, it } from "vite-plus/test";

import { rehypeScientBidi } from "./rehypeScientBidi";

describe("rehypeScientBidi", () => {
  it("keeps one direction for a complete mixed list", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "p",
          children: [{ type: "text", value: "RF — רגיש מאוד" }],
        },
        {
          type: "element",
          tagName: "p",
          children: [{ type: "text", value: "Methods and Results" }],
        },
        {
          type: "element",
          tagName: "ul",
          children: [
            {
              type: "element",
              tagName: "li",
              children: [{ type: "text", value: "Anti-CCP — ספציפי" }],
            },
            {
              type: "element",
              tagName: "li",
              children: [{ type: "text", value: "Standard deviation" }],
            },
          ],
        },
        {
          type: "element",
          tagName: "table",
          children: [
            {
              type: "element",
              tagName: "th",
              children: [{ type: "text", value: "OA" }],
            },
            {
              type: "element",
              tagName: "td",
              children: [{ type: "text", value: "אוטואימונית" }],
            },
          ],
        },
        { type: "element", tagName: "code", children: [] },
      ],
    };

    rehypeScientBidi({ direction: "rtl" })(tree);

    const elements = tree.children as Array<{
      children?: Array<{ properties?: Record<string, unknown> }>;
      properties?: Record<string, unknown>;
    }>;
    expect(elements[0]?.properties?.dir).toBe("rtl");
    expect(elements[1]?.properties?.dir).toBe("ltr");
    expect(elements[2]?.properties?.dir).toBe("ltr");
    expect(elements[2]?.children?.[0]?.properties).toBeUndefined();
    expect(elements[2]?.children?.[1]?.properties).toBeUndefined();
    expect(elements[3]?.properties?.dir).toBe("rtl");
    expect(elements[3]?.children?.[0]?.properties?.dir).toBe("ltr");
    expect(elements[3]?.children?.[1]?.properties?.dir).toBe("rtl");
    expect(elements[4]?.properties).toBeUndefined();
  });

  it("keeps headings with the section they introduce", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "h2",
          children: [{ type: "text", value: "Methods and Results" }],
        },
        {
          type: "element",
          tagName: "p",
          children: [{ type: "text", value: "ממצאים ותוצאות" }],
        },
      ],
    };

    rehypeScientBidi({ direction: "ltr", requestedDirection: "auto" })(tree);

    const elements = tree.children as Array<{ properties?: Record<string, unknown> }>;
    expect(elements[0]?.properties?.dir).toBe("rtl");
    expect(elements[1]?.properties?.dir).toBe("rtl");
  });

  it("does not let code or math steer a prose block", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "p",
          children: [
            { type: "text", value: "שלום" },
            {
              type: "element",
              tagName: "code",
              children: [{ type: "text", value: "const englishTechnicalIdentifier = true" }],
            },
            {
              type: "element",
              tagName: "math",
              children: [{ type: "text", value: "EnglishVariable" }],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "ltr", requestedDirection: "auto" })(tree);

    const paragraph = tree.children?.[0] as { properties?: Record<string, unknown> };
    expect(paragraph.properties?.dir).toBe("rtl");
  });

  it("keeps a mostly English list LTR when it contains one Hebrew word", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "ul",
          children: [
            {
              type: "element",
              tagName: "li",
              children: [{ type: "text", value: "Standard deviation and confidence interval" }],
            },
            {
              type: "element",
              tagName: "li",
              children: [{ type: "text", value: "Review the complete report שלום" }],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "rtl", requestedDirection: "auto" })(tree);

    const list = tree.children?.[0] as {
      children?: Array<{ properties?: Record<string, unknown> }>;
      properties?: Record<string, unknown>;
    };
    expect(list.properties?.dir).toBe("ltr");
    expect(list.children?.[0]?.properties).toBeUndefined();
    expect(list.children?.[1]?.properties).toBeUndefined();
  });

  it("uses the whole-table majority for structure and each cell for text flow", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "table",
          children: [
            {
              type: "element",
              tagName: "tr",
              children: [
                {
                  type: "element",
                  tagName: "th",
                  children: [{ type: "text", value: "שם" }],
                },
                {
                  type: "element",
                  tagName: "td",
                  children: [
                    {
                      type: "element",
                      tagName: "h3",
                      children: [{ type: "text", value: "English label" }],
                    },
                  ],
                },
                {
                  type: "element",
                  tagName: "td",
                  children: [{ type: "text", value: "English בתוך עברית נוספת" }],
                },
                {
                  type: "element",
                  tagName: "td",
                  children: [{ type: "text", value: "English sentence with עברית" }],
                },
                {
                  type: "element",
                  tagName: "td",
                  children: [{ type: "text", value: "123 — —" }],
                },
              ],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "ltr" })(tree);

    const table = tree.children?.[0] as {
      children?: Array<{
        children?: Array<{ children?: Array<unknown>; properties?: Record<string, unknown> }>;
      }>;
      properties?: Record<string, unknown>;
    };
    const row = table.children?.[0];
    expect(table.properties?.dir).toBe("ltr");
    expect(row?.children?.[0]?.properties?.dir).toBe("rtl");
    expect(row?.children?.[1]?.properties?.dir).toBe("ltr");
    expect(row?.children?.[2]?.properties?.dir).toBe("rtl");
    expect(row?.children?.[3]?.properties?.dir).toBe("ltr");
    expect(row?.children?.[4]?.properties?.dir).toBe("ltr");
    const heading = row?.children?.[1]?.children?.[0] as {
      properties?: Record<string, unknown>;
    };
    expect(heading.properties?.dir).toBe("ltr");
  });

  it("aligns every cell in a logical column while preserving local text direction", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "table",
          children: [
            {
              type: "element",
              tagName: "tr",
              children: [
                {
                  type: "element",
                  tagName: "th",
                  children: [{ type: "text", value: "אבחנה" }],
                },
                {
                  type: "element",
                  tagName: "th",
                  children: [{ type: "text", value: "Treatment" }],
                },
              ],
            },
            {
              type: "element",
              tagName: "tr",
              children: [
                {
                  type: "element",
                  tagName: "td",
                  children: [{ type: "text", value: "TNBC" }],
                },
                {
                  type: "element",
                  tagName: "td",
                  children: [{ type: "text", value: "טיפול" }],
                },
              ],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "rtl" })(tree);

    const rows = tree.children[0]?.children as Array<{
      children: Array<{ properties?: Record<string, unknown> }>;
    }>;
    expect(rows[1]?.children[0]?.properties?.dir).toBe("ltr");
    expect(rows[1]?.children[1]?.properties?.dir).toBe("rtl");
    expect(
      rows.map((row) => row.children[0]?.properties?.["data-scient-table-column-direction"]),
    ).toEqual(["rtl", "rtl"]);
    expect(
      rows.map((row) => row.children[1]?.properties?.["data-scient-table-column-direction"]),
    ).toEqual(["ltr", "ltr"]);
  });

  it("maps row spans to logical columns and leaves authored alignment authoritative", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "table",
          children: [
            {
              type: "element",
              tagName: "tr",
              children: [
                {
                  type: "element",
                  tagName: "th",
                  properties: { rowSpan: 2 },
                  children: [{ type: "text", value: "אבחנה" }],
                },
                {
                  type: "element",
                  tagName: "th",
                  properties: { align: "center" },
                  children: [{ type: "text", value: "Treatment" }],
                },
              ],
            },
            {
              type: "element",
              tagName: "tr",
              children: [
                {
                  type: "element",
                  tagName: "td",
                  children: [{ type: "text", value: "English detail" }],
                },
              ],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "rtl" })(tree);

    const rows = tree.children[0]?.children as Array<{
      children: Array<{ properties?: Record<string, unknown> }>;
    }>;
    expect(rows[0]?.children[0]?.properties?.["data-scient-table-column-direction"]).toBe("rtl");
    expect(
      rows[0]?.children[1]?.properties?.["data-scient-table-column-direction"],
    ).toBeUndefined();
    expect(rows[1]?.children[0]?.properties?.["data-scient-table-column-direction"]).toBe("ltr");
  });

  it("does not mistake ordinary English table prose for a technical identifier", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "table",
          children: [
            {
              type: "element",
              tagName: "td",
              children: [{ type: "text", value: "Standard treatment and clinical follow-up" }],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "rtl" })(tree);

    const table = tree.children[0] as { properties?: Record<string, unknown> };
    expect(table.properties?.dir).toBe("ltr");
  });

  it("keeps a table nested in a list on its own aggregate direction", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "ul",
          children: [
            {
              type: "element",
              tagName: "li",
              children: [
                { type: "text", value: "פריט" },
                {
                  type: "element",
                  tagName: "table",
                  children: [
                    {
                      type: "element",
                      tagName: "td",
                      children: [{ type: "text", value: "English" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "rtl" })(tree);

    const list = tree.children?.[0] as {
      children?: Array<{ children?: Array<{ properties?: Record<string, unknown> }> }>;
    };
    const table = list.children?.[0]?.children?.[1] as {
      properties?: Record<string, unknown>;
      children?: Array<{ properties?: Record<string, unknown> }>;
    };
    expect(table.properties?.dir).toBe("ltr");
    expect(table.children?.[0]?.properties?.dir).toBe("ltr");
  });

  it("keeps nested lists in the parent list direction", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "ul",
          children: [
            {
              type: "element",
              tagName: "li",
              children: [
                { type: "text", value: "ממצא עברי משמעותי נוסף וברור" },
                {
                  type: "element",
                  tagName: "ol",
                  children: [
                    {
                      type: "element",
                      tagName: "li",
                      children: [{ type: "text", value: "English detail" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "ltr" })(tree);

    const list = tree.children?.[0] as {
      children?: Array<{ children?: Array<{ properties?: Record<string, unknown> }> }>;
      properties?: Record<string, unknown>;
    };
    const nestedList = list.children?.[0]?.children?.[1] as {
      children?: Array<{ properties?: Record<string, unknown> }>;
      properties?: Record<string, unknown>;
    };
    expect(list.properties?.dir).toBe("rtl");
    expect(nestedList.properties?.dir).toBe("rtl");
    expect(nestedList.children?.[0]?.properties).toBeUndefined();
  });

  it("respects an explicit conversation direction for the whole list", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "ul",
          children: [
            {
              type: "element",
              tagName: "li",
              children: [{ type: "text", value: "Hebrew — שלום" }],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "ltr", requestedDirection: "ltr" })(tree);

    const list = tree.children?.[0] as { properties?: Record<string, unknown> };
    expect(list.properties?.dir).toBe("ltr");
  });

  type ArrowNode = {
    type?: string;
    value?: string;
    properties?: { className?: ReadonlyArray<string> };
    children?: ReadonlyArray<{ value?: string }>;
  };
  // Text and wrapper spans in order, as `text:<value>` or `span.<classes>:<arrow>`.
  const transformedParagraph = (text: string, options: Parameters<typeof rehypeScientBidi>[0]) => {
    const tree = {
      type: "root",
      children: [{ type: "element", tagName: "p", children: [{ type: "text", value: text }] }],
    };
    rehypeScientBidi(options)(tree);
    const paragraph = tree.children[0] as { children?: ReadonlyArray<ArrowNode> };
    return (paragraph.children ?? []).map((node) =>
      node.type === "text"
        ? `text:${node.value}`
        : `span.${(node.properties?.className ?? []).join(".")}:${node.children?.[0]?.value}`,
    );
  };

  it.each([
    {
      name: "wraps double arrows in styled spans in RTL prose",
      text: "שלב ראשון ⇒ שלב שני",
      options: { direction: "rtl" },
      expected: ["text:שלב ראשון ", "span.scient-flow-arrow:⇐", "text: שלב שני"],
    },
    {
      name: "wraps long single arrows with an additional lift class",
      text: "שלב ראשון ⟶ שלב שני",
      options: { direction: "rtl" },
      expected: [
        "text:שלב ראשון ",
        "span.scient-flow-arrow.scient-flow-arrow-long:⟵",
        "text: שלב שני",
      ],
    },
    {
      name: "mirrors basic arrows without wrapping them",
      text: "שלב ראשון → שלב שני",
      options: { direction: "rtl" },
      expected: ["text:שלב ראשון ← שלב שני"],
    },
    {
      name: "does not wrap arrows when message direction is LTR",
      text: "שלום ⇒ עולם",
      options: { direction: "ltr" },
      expected: ["text:שלום ⇒ עולם"],
    },
    {
      name: "leaves arrows alone in RTL prose when the user chose LTR",
      text: "שלום ⇒ עולם",
      options: { direction: "rtl", requestedDirection: "ltr" },
      expected: ["text:שלום ⇒ עולם"],
    },
  ] as const)("$name", ({ text, options, expected }) => {
    expect(transformedParagraph(text, options)).toEqual(expected);
  });

  it("does not wrap styled arrows inside code blocks", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "p",
          children: [
            {
              type: "element",
              tagName: "code",
              children: [{ type: "text", value: "שלום ⇒ עולם" }],
            },
          ],
        },
      ],
    };

    rehypeScientBidi({ direction: "rtl" })(tree);

    const paragraph = tree.children?.[0] as {
      children?: Array<{
        type?: string;
        tagName?: string;
        children?: Array<{ type?: string; value?: string }>;
      }>;
    };
    expect(paragraph.children?.length).toBe(1);
    expect(paragraph.children?.[0]?.tagName).toBe("code");
    expect(paragraph.children?.[0]?.children?.[0]?.type).toBe("text");
    expect(paragraph.children?.[0]?.children?.[0]?.value).toBe("שלום ⇒ עולם");
  });
});
