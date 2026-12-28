import type { ProviderOptionDescriptor, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { WhatsAppReplySpeed } from "@t3tools/contracts/scient/whatsapp";

export function fastOption(
  descriptors: readonly ProviderOptionDescriptor[] = [],
): ProviderOptionSelection | undefined {
  for (const d of descriptors) {
    if (d.type === "boolean" && d.id === "fastMode") return { id: d.id, value: true };
    if (d.type === "select" && d.id === "serviceTier") {
      const fast = d.options.find(
        (o) => o.label === "Fast" || o.id === "fast" || o.id === "priority",
      );
      if (fast) return { id: d.id, value: fast.id };
    }
  }
  return;
}

// Change only exposed controls on the exact selected model. Existing threads
// keep their selections, including any explicit speed setting.
export function replyOptions(
  descriptors: readonly ProviderOptionDescriptor[] = [],
  defaults: readonly ProviderOptionSelection[] = [],
  speed: WhatsAppReplySpeed = "balanced",
) {
  const options = new Map(defaults.map((o) => [o.id, o]));
  if (speed !== "default") {
    const effort = descriptors.find(
      (d) =>
        d.type === "select" &&
        (d.role === "reasoning" ||
          [
            "reasoningEffort",
            "effort",
            "thinkingLevel",
            "thought_level",
            "thinking",
            "variant",
          ].includes(d.id)) &&
        d.options.some((o) => o.id === "medium"),
    );
    if (effort) options.set(effort.id, { id: effort.id, value: "medium" });
    const fast = fastOption(descriptors);
    if (speed === "fast" && fast) options.set(fast.id, fast);
  }
  return Array.from(options.values());
}
