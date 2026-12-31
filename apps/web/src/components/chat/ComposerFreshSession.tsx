import { mSource, msg } from "gt-react";
import { EraserIcon } from "lucide-react";

import type { MessageResolver } from "../../i18n/messages";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Shown while a thread is cleared; dismissing it brings the conversation back. */
export function freshSessionBannerItem(
  onUndo: () => void,
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  return {
    id: "fresh-session",
    variant: "info",
    icon: <EraserIcon />,
    title: resolve(msg("Thread cleared")),
    description: resolve(msg("Your next message starts a new agent.")),
    dismissLabel: resolve(msg("Bring the conversation back")),
    onDismiss: onUndo,
  };
}
