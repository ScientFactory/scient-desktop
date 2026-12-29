import { useRef } from "react";
import { useRecordScientAnalytics } from "./client";

/** One nonempty input edit per search session. Restores, loads and pagination do not count. */
export function useSearchAction(feature: "extensions.search.edited" | "providers.search.edited") {
  const record = useRecordScientAnalytics();
  const counted = useRef(false);
  return {
    changed(value: string) {
      if (!value.trim()) {
        counted.current = false;
        return;
      }
      if (counted.current) return;
      counted.current = true;
      record({ name: "feature.used", properties: { feature, surface: "settings" } });
    },
    blurred() {
      counted.current = false;
    },
  };
}
