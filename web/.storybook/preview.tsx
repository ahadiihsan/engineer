import type { Preview } from "@storybook/react-vite";
import { useLayoutEffect } from "react";
import { cx } from "../ds/cx";
import "./preview.css";

const preview: Preview = {
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    options: { storySort: { order: ["Foundations", "Components", "In context"] } },
  },
  globalTypes: {
    theme: {
      description: "Theme",
      toolbar: {
        icon: "contrast",
        dynamicTitle: true,
        items: [
          { value: "light", title: "Light" },
          { value: "dark", title: "Dark" },
        ],
      },
    },
  },
  initialGlobals: { theme: "light" },
  decorators: [
    (Story, { globals, parameters, viewMode }) => {
      const isDark = globals.theme === "dark";
      useLayoutEffect(() => {
        document.documentElement.classList.toggle("dark", isDark);
      }, [isDark]);
      return (
        <div
          className={cx(
            "bg-surface font-sans text-body text-ink antialiased",
            !parameters.isPage && "p-8",
            viewMode === "story" && "min-h-dvh",
          )}
        >
          <Story />
        </div>
      );
    },
  ],
};

export default preview;
