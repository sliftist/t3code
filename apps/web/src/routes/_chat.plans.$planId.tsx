import { createFileRoute } from "@tanstack/react-router";

import { PlanPane } from "../components/plans/PlanPane";
import { SidebarInset } from "../components/ui/sidebar";

function PlanRoute() {
  const { planId } = Route.useParams();
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      <PlanPane planId={planId} />
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/plans/$planId")({
  component: PlanRoute,
});
