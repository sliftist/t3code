import { createFileRoute } from "@tanstack/react-router";

import { SummaryLabPage } from "../components/summaryLab/SummaryLabPage";

export const Route = createFileRoute("/_chat/summary-lab")({
  component: SummaryLabPage,
});
