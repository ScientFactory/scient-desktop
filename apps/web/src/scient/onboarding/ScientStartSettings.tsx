import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { ScientProjectImportAction } from "./ScientProjectImportAction";
import { SCIENT_START_ITEM_CLASS, ScientStartItem } from "./ScientStartItem";
import { WorkProfileSettingsItem } from "./WorkProfileSettingsItem";

/** The top of General settings: the ways to set Scient up, side by side, stacked when narrow. */
export function ScientStartSettings() {
  const gt = useGT();
  return (
    <div className="@container">
      <div className="grid @min-[40rem]:grid-cols-3">
        <Link className={SCIENT_START_ITEM_CLASS} to="/getting-started">
          <ScientStartItem
            title={<T>Getting started</T>}
            description={gt`Connect an AI and start working.`}
          />
        </Link>
        <ScientProjectImportAction startItem />
        <WorkProfileSettingsItem />
      </div>
    </div>
  );
}
