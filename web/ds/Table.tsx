import {
  Cell,
  Column,
  Row,
  Table as AriaTable,
  TableBody as AriaTableBody,
  TableHeader as AriaTableHeader,
  type CellProps,
  type ColumnProps,
  type RowProps,
  type TableBodyProps,
  type TableHeaderProps,
  type TableProps as AriaTableProps,
} from "react-aria-components";
import { cx } from "./cx";

interface TableProps extends Omit<AriaTableProps, "className" | "style"> {
  /** Read aloud: what the rows are. */
  label: string;
  className?: string;
}

/** Rows that are compared column by column. It scrolls sideways on its own when the page is too narrow. */
export function Table({ label, className, ...props }: TableProps) {
  return (
    <div className={cx("w-full overflow-x-auto", className)}>
      <AriaTable {...props} aria-label={label} className="w-full border-collapse text-start text-body text-ink" />
    </div>
  );
}

export function TableHeader<T extends object>(props: TableHeaderProps<T>) {
  return <AriaTableHeader {...props} className="border-b border-line" />;
}

export function TableColumn({ className, ...props }: Omit<ColumnProps, "className" | "style"> & { className?: string }) {
  return <Column {...props} className={cx("h-9 px-3 text-start text-caption whitespace-nowrap text-ink-soft outline-none", className)} />;
}

export function TableBody<T extends object>(props: TableBodyProps<T>) {
  return <AriaTableBody {...props} className="[&>tr:last-child]:border-b-0" />;
}

export function TableRow<T extends object>({ className, ...props }: Omit<RowProps<T>, "className" | "style"> & { className?: string }) {
  return (
    <Row
      {...props}
      className={cx(
        "border-b border-line outline-none transition-[background-color] duration-100 data-hovered:bg-ink/3 data-focus-visible:bg-ink/6 data-selected:bg-ink/6 data-[href]:cursor-pointer",
        className,
      )}
    />
  );
}

export function TableCell({ className, ...props }: Omit<CellProps, "className" | "style"> & { className?: string }) {
  return <Cell {...props} className={cx("h-11 px-3 align-middle outline-none tabular-nums", className)} />;
}
