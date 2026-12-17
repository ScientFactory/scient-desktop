// SCIENT-OWNED: the interface text weight picker beside the interface font size.
import { InterfaceFontWeight } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { msg, useGT, useMessages, type Msg } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger } from "../../components/ui/select";
import { WidestSelectValue } from "./WidestSelectValue";

const isInterfaceFontWeight = Schema.is(InterfaceFontWeight);
const INTERFACE_FONT_WEIGHT_LABELS: Record<InterfaceFontWeight, string | Msg> = {
  300: msg({ context: "font weight" })`Light`,
  400: msg({ context: "font weight" })`Regular`,
  500: msg({ context: "font weight" })`Medium`,
};

export function InterfaceFontWeightSelect({
  weight,
}: {
  readonly weight: {
    value: InterfaceFontWeight;
    onChange: (value: InterfaceFontWeight) => void;
  };
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <Select
      value={String(weight.value)}
      onValueChange={(next) => {
        const parsed = typeof next === "string" ? Number(next) : null;
        if (isInterfaceFontWeight(parsed)) weight.onChange(parsed);
      }}
    >
      <SelectTrigger
        size="sm"
        // Shares its row with two lists: it takes the width of its longest option, not the
        // minimum width a settings row gives its lists.
        className="w-auto min-w-0! shrink-0"
        aria-label={gt`Interface text weight`}
      >
        <WidestSelectValue
          value={m(INTERFACE_FONT_WEIGHT_LABELS[weight.value])}
          options={InterfaceFontWeight.literals.map((value) =>
            m(INTERFACE_FONT_WEIGHT_LABELS[value]),
          )}
        />
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {InterfaceFontWeight.literals.map((value) => (
          <SelectItem hideIndicator key={value} value={String(value)}>
            {m(INTERFACE_FONT_WEIGHT_LABELS[value])}: {value}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
