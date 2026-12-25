import { ProgressBar } from "react-aria-components";
import { cx } from "./cx";

const SIZES = { small: "size-3.5 border-[1.5px]", medium: "size-4 border-2", large: "size-6 border-2" } as const;

interface SpinnerProps {
  /** Read aloud: what is being waited for. */
  label?: string;
  size?: keyof typeof SIZES;
  className?: string;
}

/** Work with no known end. Where the shape of the result is known, use a Skeleton instead. */
export function Spinner({ label = "Loading", size = "medium", className }: SpinnerProps) {
  return (
    <ProgressBar aria-label={label} isIndeterminate className={cx("inline-flex shrink-0 items-center justify-center", className)}>
      <span className={cx("rounded-full border-current border-e-transparent motion-safe:animate-spin", SIZES[size])} />
    </ProgressBar>
  );
}
