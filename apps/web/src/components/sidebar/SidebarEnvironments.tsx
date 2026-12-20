import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import {
  useEnvironmentMachines,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { textDirection } from "~/textDirection";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";

/** Every machine this app knows. A click adds a project on that one. */
export function SidebarEnvironments({
  onAddProject,
}: {
  readonly onAddProject: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const machines = useEnvironmentMachines();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  if (environments.length === 0) return null;
  const ordered = environments.toSorted(
    (left, right) =>
      Number(right.environmentId === primaryEnvironmentId) -
        Number(left.environmentId === primaryEnvironmentId) ||
      left.label.localeCompare(right.label),
  );
  return (
    <div className="mt-1.5 flex flex-col border-b border-sidebar-border pb-1.5">
      <span className="mb-1 px-2 text-2xs font-medium tracking-wide text-sidebar-muted-foreground uppercase select-none">
        <T>Environments</T>
      </span>
      <div className="flex max-h-[116px] flex-col gap-0.5 overflow-y-auto overscroll-contain pr-0.5">
        {ordered.map(({ environmentId, label, connection }) => {
          const connected = connection.phase === "connected";
          return (
            <button
              key={environmentId}
              type="button"
              disabled={!connected}
              title={
                connected
                  ? gt`Add a project on ${{ machine: label }}`
                  : gt`${{ machine: label }} is not connected`
              }
              onClick={() => onAddProject(environmentId)}
              className="group flex h-7 w-full shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
            >
              <EnvironmentMachineIcon
                aria-hidden
                kind={machines.get(environmentId) ?? "server"}
                className="size-4 shrink-0 text-sidebar-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate" dir={textDirection(label)}>
                {label}
              </span>
              <PlusIcon
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0 text-sidebar-muted-foreground opacity-0",
                  connected && "group-hover:opacity-100 group-focus-visible:opacity-100",
                )}
              />
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  connected ? "bg-success" : "bg-muted-foreground",
                )}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
