import type { StorybookConfig } from "@storybook/react-vite";

const config: StorybookConfig = {
  framework: "@storybook/react-vite",
  stories: ["../ds/**/*.stories.tsx", "../src/**/*.stories.tsx"],
  storySorts: [{ order: ["Foundations", "Components", "Workspaces", ["Workspace list"], "Chat", ["Chat list"], "In context"] }],
  addons: ["@storybook/addon-docs", "@storybook/addon-a11y"],
  staticDirs: ["../public"],
  features: { sidebarOnboardingChecklist: false },
  // Nothing about this project is sent to Storybook.
  core: { disableTelemetry: true, disableWhatsNewNotifications: true, enableCrashReports: false },
};

export default config;
