import type { ReactNode, Ref } from "react";
import type { IconName } from "../Icon";

export interface NavigationItem<Id extends string> {
  id: Id;
  label: string;
  icon: IconName;
  /** `label` is shown to people; `keys` is the aria-keyshortcuts form. */
  shortcut?: { label: string; keys: string };
}

/** What the sidebar and the topbar have in common, so either can be used for the same pages. */
export interface NavigationProps<Id extends string> {
  items: readonly NavigationItem<Id>[];
  current: Id;
  onSelect: (id: Id) => void;
  /** Small controls that are always at hand, such as the theme switch. */
  tools: ReactNode;
  navRef?: Ref<HTMLElement>;
}
