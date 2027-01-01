// SCIENT-FORK:START — short test files that leave nothing behind share a process.
import config from "../../vite.package.config.ts";
import { withSharedProcess } from "../shared/src/testing/sharedProcessProjects.ts";
import pureUnitFiles from "./pureUnitFiles.json" with { type: "json" };

export default withSharedProcess(config, pureUnitFiles);
// SCIENT-FORK:END
