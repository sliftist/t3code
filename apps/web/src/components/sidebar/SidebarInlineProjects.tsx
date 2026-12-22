import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  ListChecksIcon,
  SettingsIcon,
  StickyNoteIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { textDirection } from "~/textDirection";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { SidebarFoldTitle, useSidebarFold } from "./SidebarFoldTitle";

export interface SidebarInlineProjectsProps {
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onSelectProject: (projectGroup: SidebarProjectSnapshot) => void;
  readonly onToggleProjectScopeKey: (key: string) => void;
  readonly onOpenProjectSettings: (projectGroup: SidebarProjectSnapshot) => void;
  readonly onOpenAddProject: () => void;
  readonly onOpenNotes: () => void;
  readonly onOpenPlans: () => void;
  readonly onOpenSummaryLab: () => void;
}

export function SidebarInlineProjects({
  scopeGroups,
  projectScopeKeys,
  showProjectEnvironments,
  primaryEnvironmentId,
  environmentMachineById,
  onSetProjectScopeKeys,
  onSelectProject,
  onToggleProjectScopeKey,
  onOpenProjectSettings,
  onOpenAddProject,
  onOpenNotes,
  onOpenPlans,
  onOpenSummaryLab,
}: SidebarInlineProjectsProps) {
  const gt = useGT();
  const selectedSet = new Set(projectScopeKeys);
  const allSelected = projectScopeKeys.length === 0;
  const [open, toggleOpen] = useSidebarFold("projects");
  // Folded, the list still says which projects the threads below are limited to.
  const shownProjects = scopeGroups
    .filter((project) => selectedSet.has(project.projectKey))
    .map((project) => project.displayName)
    .join(", ");

  return (
    <div
      className={cn(
        "mt-1.5 flex flex-col border-b border-sidebar-border pb-1.5",
        // The title and two rows at least; the list takes what the header has left.
        open ? "min-h-22" : "shrink-0",
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-1 px-2">
        <SidebarFoldTitle open={open} onToggle={toggleOpen}>
          <T>Projects</T>
          {!open && shownProjects !== "" ? (
            <span className="min-w-0 truncate tracking-normal text-sidebar-foreground normal-case">
              {shownProjects}
            </span>
          ) : null}
        </SidebarFoldTitle>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onOpenPlans}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-info-foreground transition-colors hover:bg-sidebar-row-hover"
          >
            <ListChecksIcon className="size-3.5 shrink-0" />
            <span>
              <T>Plans</T>
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenNotes}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-amber-300 transition-colors hover:bg-sidebar-row-hover hover:text-amber-200"
          >
            <StickyNoteIcon className="size-3.5 shrink-0" />
            <span>
              <T>Notes</T>
            </span>
          </button>
          <button
            type="button"
            title={gt`Summary Tree Lab`}
            aria-label={gt`Summary Tree Lab`}
            onClick={onOpenSummaryLab}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-sky-400 transition-colors hover:bg-sidebar-row-hover hover:text-sky-300"
          >
            <GitBranchIcon className="size-3.5 shrink-0" />
          </button>
          <button
            type="button"
            title={gt`Add project`}
            aria-label={gt`Add project`}
            onClick={onOpenAddProject}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover"
          >
            <FolderPlusIcon className="size-3.5 shrink-0" />
          </button>
        </div>
      </div>

      <div
        role="listbox"
        aria-label={gt`Projects`}
        hidden={!open}
        className={cn(
          "mt-1 min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain pr-0.5",
          open && "flex",
        )}
      >
        <button
          type="button"
          role="option"
          aria-selected={allSelected}
          onClick={() => onSetProjectScopeKeys([])}
          className={cn(
            "group flex h-7 w-full shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
            allSelected
              ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-row-hover",
          )}
        >
          <span className="relative flex shrink-0">
            <FolderIcon className="size-4 shrink-0" />
            {allSelected ? (
              <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-2.5 place-items-center rounded-full bg-primary ring-1 ring-sidebar">
                <CheckIcon
                  className="size-1.5 text-primary-foreground"
                  strokeWidth={4}
                  aria-hidden
                />
              </span>
            ) : null}
          </span>
          <span className="min-w-0 flex-1 truncate">
            <T>All projects</T>
          </span>
        </button>

        {scopeGroups.map((project) => {
          const isSelected = selectedSet.has(project.projectKey);
          return (
            <div
              key={project.projectKey}
              className={cn(
                "group flex h-7 w-full shrink-0 items-center rounded-md text-xs transition-colors",
                isSelected
                  ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
                  : "text-sidebar-foreground hover:bg-sidebar-row-hover",
              )}
            >
              <button
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey) {
                    onToggleProjectScopeKey(project.projectKey);
                  } else {
                    onSelectProject(project);
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onOpenProjectSettings(project);
                }}
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 text-left"
              >
                <span className="relative flex shrink-0">
                  <ProjectFavicon
                    project={project}
                    fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                    className="size-4 shrink-0"
                    defer
                  />
                  {isSelected ? (
                    <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-2.5 place-items-center rounded-full bg-primary ring-1 ring-sidebar">
                      <CheckIcon
                        className="size-1.5 text-primary-foreground"
                        strokeWidth={4}
                        aria-hidden
                      />
                    </span>
                  ) : null}
                </span>
                <span
                  className="min-w-0 flex-1 truncate"
                  dir={textDirection(project.displayName) ?? "auto"}
                >
                  {project.displayName}
                </span>
                {showProjectEnvironments ? (
                  <ProjectEnvironmentBadge
                    group={project}
                    primaryEnvironmentId={primaryEnvironmentId}
                    machineByEnvironmentId={environmentMachineById}
                  />
                ) : null}
              </button>
              <button
                type="button"
                aria-label={gt`Project settings for ${{ project: project.displayName }}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenProjectSettings(project);
                }}
                className="mr-1 grid size-5 shrink-0 cursor-pointer place-items-center rounded text-sidebar-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-row-hover hover:text-sidebar-foreground group-hover:opacity-100 focus-visible:opacity-100"
              >
                <SettingsIcon className="size-3" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
