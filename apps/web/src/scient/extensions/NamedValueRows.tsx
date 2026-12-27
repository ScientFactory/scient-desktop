import { PlusIcon, XIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { SecretInput } from "../../components/settings/SecretInput";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";

export interface NamedValue {
  readonly id: number;
  readonly name: string;
  readonly value: string;
  readonly secret: boolean;
  /** Its value is saved and stays unless another is typed. */
  readonly saved?: boolean;
  /** Its typed key left the form with a save that failed, so it has to be typed again. */
  readonly retype?: boolean;
}

let lastId = 0;
export const newNamedValue = (from: Partial<Omit<NamedValue, "id">> = {}): NamedValue => ({
  name: "",
  value: "",
  secret: false,
  ...from,
  id: ++lastId,
});

/** Rows of a name, its value and whether it is a key: a command's variables or a URL's headers. */
export function NamedValueRows({
  kind,
  values,
  onChange,
}: {
  readonly kind: "variable" | "header";
  readonly values: ReadonlyArray<NamedValue>;
  readonly onChange: (values: ReadonlyArray<NamedValue>) => void;
}) {
  const gt = useGT();
  const header = kind === "header";
  const patch = (id: number, next: Partial<NamedValue>) =>
    onChange(values.map((item) => (item.id === id ? { ...item, ...next } : item)));
  return (
    <div className="grid grid-cols-1 gap-2">
      <div className="flex items-center justify-between">
        <Label>{header ? <T>Request headers</T> : <T>Environment variables</T>}</Label>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => onChange([...values, newNamedValue()])}
        >
          <PlusIcon aria-hidden />
          {header ? <T>Add header</T> : <T>Add variable</T>}
        </Button>
      </div>
      {values.map((item) => {
        const ValueInput = item.secret ? SecretInput : Input;
        const retype = item.retype === true && item.value.trim() === "";
        return (
          <div key={item.id} className="flex items-center gap-2">
            <Input
              aria-label={header ? gt`Header name` : gt`Variable name`}
              className="w-40"
              // oxlint-disable-next-line t3code/no-untranslated-copy -- the shape of a name
              placeholder={header ? "X-Name" : "NAME"}
              value={item.name}
              spellCheck={false}
              onChange={(event) => patch(item.id, { name: event.target.value })}
            />
            <ValueInput
              aria-label={
                item.name
                  ? gt`${{ name: item.name }} value`
                  : header
                    ? gt`Header value`
                    : gt`Variable value`
              }
              className="min-w-0 flex-1"
              aria-invalid={retype || undefined}
              placeholder={retype ? gt`Enter the key again` : item.saved ? gt`Saved` : undefined}
              value={item.value}
              onChange={(event) => patch(item.id, { value: event.target.value })}
            />
            <label className="flex items-center gap-1.5 text-xs">
              <Checkbox
                checked={item.secret}
                // A saved key stays hidden until another value replaces it.
                disabled={item.saved === true && item.secret && item.value === ""}
                onCheckedChange={(checked) => patch(item.id, { secret: checked === true })}
              />
              {gt({ context: "marks a variable as a secret key" })`Key`}
            </label>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={
                item.name
                  ? gt`Remove ${{ name: item.name }}`
                  : header
                    ? gt`Remove header`
                    : gt`Remove variable`
              }
              onClick={() => onChange(values.filter((other) => other.id !== item.id))}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        );
      })}
    </div>
  );
}
