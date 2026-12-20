import type { ReactNode } from "react";

export function DraftHeroProjectHeading({
  children,
}: {
  children: ReactNode;
  projectName: string;
}) {
  return (
    <div className="group/draft-hero relative w-full" data-inline="true">
      <h1 className="flex w-full items-center justify-center text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
        <span className="flex min-w-0 max-w-full items-baseline justify-center">
          <span className="min-w-0">{children}</span>
        </span>
      </h1>
    </div>
  );
}
