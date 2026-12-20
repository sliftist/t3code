import { createFileRoute } from "@tanstack/react-router";

import { PlanPane } from "../components/plans/PlanPane";
import { SidebarInset } from "../components/ui/sidebar";
import { PLAN_LIST_PANE_ID } from "../splitPaneStore";

function PlansIndexRoute() {
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      <PlanPane planId={PLAN_LIST_PANE_ID} />
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/plans/")({
  component: PlansIndexRoute,
});
