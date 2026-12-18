import { createFileRoute } from "@tanstack/react-router";
import { FinishSignIn } from "../scient/accounts/FinishSignIn";

export const Route = createFileRoute("/finish")({ component: FinishSignIn });
