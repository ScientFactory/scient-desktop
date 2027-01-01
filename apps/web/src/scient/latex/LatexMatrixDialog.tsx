import { useFocusOnOpen } from "../writing/menuCommand";
import { useState } from "react";
import { Input } from "~/components/ui/input";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogPanel,
} from "~/components/ui/dialog";
import type { MatrixEnvironment } from "../math/input/matrix";
import { LatexMatrixBrackets, type MatrixChoice } from "./LatexMatrixSizeMenu";
import { T, useGT } from "gt-react";

export function LatexMatrixDialog({
  open,
  environment,
  onEnvironmentChange,
  onOpenChange,
  onInsert,
  display,
}: {
  open: boolean;
  environment: MatrixEnvironment;
  onEnvironmentChange: (value: MatrixEnvironment) => void;
  onOpenChange: (open: boolean, outside?: boolean) => void;
  onInsert: (choice: MatrixChoice) => void;
  display: boolean;
}) {
  const gt = useGT();
  const [, rowsRef] = useFocusOnOpen<HTMLInputElement>(open);
  const [rows, setRows] = useState(2);
  const [columns, setColumns] = useState(2);
  const valid = [rows, columns].every((n) => Number.isInteger(n) && n >= 1 && n <= 20);
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) =>
        onOpenChange(next, details.reason === "outside-press" || details.reason === "focus-out")
      }
    >
      <DialogPopup data-dock-command-scope="latex" initialFocus={false} finalFocus={false}>
        <DialogHeader>
          <DialogTitle>
            <T>Matrix</T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose its size and brackets, then fill in the cells.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="scient-writing-dialog"
            onSubmit={(event) => {
              event.preventDefault();
              if (valid) onInsert({ environment, rows, columns, display });
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              <label>
                <T>Rows</T>{" "}
                <Input
                  ref={rowsRef}
                  aria-label={gt`Matrix rows`}
                  type="number"
                  min={1}
                  max={20}
                  value={Number.isFinite(rows) ? rows : ""}
                  onChange={(event) => setRows(event.currentTarget.valueAsNumber)}
                />
              </label>
              <label>
                <T>Columns</T>{" "}
                <Input
                  aria-label={gt`Matrix columns`}
                  type="number"
                  min={1}
                  max={20}
                  value={Number.isFinite(columns) ? columns : ""}
                  onChange={(event) => setColumns(event.currentTarget.valueAsNumber)}
                />
              </label>
              <div className="col-span-2">
                <LatexMatrixBrackets value={environment} onChange={onEnvironmentChange} />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                <T>Cancel</T>
              </Button>
              <Button type="submit" disabled={!valid}>
                <T>Insert matrix</T>
              </Button>
            </div>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
