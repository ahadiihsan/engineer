import { RiCloseLine } from "@remixicon/react";
import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { Dialog as AriaDialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Button, IconButton } from "./Button";
import { cx } from "./cx";
import { Notice } from "./Notice";

const WIDTHS = {
  small: "max-w-md",
  medium: "max-w-xl",
  large: "max-w-4xl",
  /** A workplace of its own, such as one work item with its chat and its files. */
  full: "h-[min(92vh,920px)] max-w-[min(1420px,95vw)]",
} as const;

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  size?: keyof typeof WIDTHS;
  /** While work runs, the dialog can't be closed by accident. */
  isBusy?: boolean;
  /** Warns about a decision: read aloud at once, and not closed by a click beside it. */
  isAlert?: boolean;
  /** Beside the title, such as a download link. */
  action?: ReactNode;
  /** The buttons at the bottom. The main one comes last. */
  footer?: ReactNode;
  /** Makes the dialog a form: Enter and the submit button call this. */
  onSubmit?: () => void;
  children?: ReactNode;
}

/** A window above the page for one short task. Long content scrolls between the title and the buttons. */
export function Dialog({
  isOpen,
  onClose,
  title,
  description,
  size = "medium",
  isBusy = false,
  isAlert = false,
  action,
  footer,
  onSubmit,
  children,
}: DialogProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // A dialog opened from inside another form must not submit that one too.
    event.stopPropagation();
    if (!isBusy) onSubmit?.();
  };
  const content = (
    <>
      {children && <div className="min-h-0 overflow-y-auto px-5 pt-1 pb-5">{children}</div>}
      {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line bg-ground/60 px-5 py-3">{footer}</div>}
    </>
  );

  return (
    <DialogFrame
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size={size}
      isBusy={isBusy}
      isAlert={isAlert}
    >
      <div className="flex shrink-0 items-start gap-3 pt-4 pb-3 ps-5 pe-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
          <Heading slot="title" className="wrap-anywhere text-heading text-balance">{title}</Heading>
          {description && <p className="wrap-anywhere text-body text-pretty text-ink-soft">{description}</p>}
        </div>
        {action}
        <IconButton icon={RiCloseLine} label="Close" size="small" isDisabled={isBusy} onPress={onClose} />
      </div>
      {onSubmit ? (
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">{content}</form>
      ) : (
        content
      )}
    </DialogFrame>
  );
}

interface DialogFrameProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  size?: keyof typeof WIDTHS;
  /** Read aloud when there is no DialogHeader to name it. */
  label?: string;
  /** While work runs, it can't be closed by accident. */
  isBusy?: boolean;
  isAlert?: boolean;
  /** `end` makes it a drawer: full height, at the far edge, for details of what stays visible beside it. */
  placement?: "center" | "end";
  className?: string;
  children: ReactNode;
}

/**
 * When the focused button goes away or is turned off, the focus is lost, or React Aria moves it to the first
 * field of the window, where the next key press would land. The window itself takes the focus instead.
 */
function useFocusKeptOnWindow() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const onFocusOut = ({ target }: FocusEvent) => {
      // Only after the page is updated is it known whether the element is of use or just lost the focus.
      queueMicrotask(() => {
        const { activeElement, body } = dialog.ownerDocument;
        const isOfNoUse = target instanceof Element && (!target.isConnected || target.matches(":disabled"));
        const isFocusLost = !activeElement || activeElement === body || activeElement === target;
        if (isOfNoUse && isFocusLost && dialog.isConnected) dialog.focus();
      });
    };
    dialog.addEventListener("focusout", onFocusOut);
    return () => dialog.removeEventListener("focusout", onFocusOut);
  }, []);
  return ref;
}

function WindowContent({ label, isAlert, children }: Pick<DialogFrameProps, "label" | "isAlert" | "children">) {
  const ref = useFocusKeptOnWindow();
  return (
    <AriaDialog ref={ref} aria-label={label} role={isAlert ? "alertdialog" : "dialog"} className="flex min-h-0 flex-1 flex-col outline-none">
      {children}
    </AriaDialog>
  );
}

/**
 * The window itself, for a dialog with its own layout: put a DialogHeader, a DialogBody and a DialogFooter inside,
 * or panes side by side. For one short task, Dialog does all of this from a few props.
 */
export function DialogFrame({
  isOpen,
  onOpenChange,
  size = "medium",
  label,
  isBusy = false,
  isAlert = false,
  placement = "center",
  className,
  children,
}: DialogFrameProps) {
  const isDrawer = placement === "end";
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable={!isBusy && !isAlert}
      isKeyboardDismissDisabled={isBusy}
      className={cx(
        "fixed inset-0 z-50 flex bg-(--scrim) font-sans backdrop-blur-[2px] motion-safe:data-entering:animate-fade-in motion-safe:data-exiting:animate-fade-out",
        isDrawer ? "items-stretch justify-end p-2 sm:p-3" : "items-center justify-center p-4",
      )}
    >
      <Modal
        className={cx(
          "flex max-h-full w-full flex-col overflow-hidden rounded-panel border border-line bg-surface text-ink shadow-modal",
          isDrawer
            ? "motion-safe:data-entering:animate-drawer-in motion-safe:data-exiting:animate-drawer-out"
            : "motion-safe:data-entering:animate-modal-in motion-safe:data-exiting:animate-modal-out",
          WIDTHS[size],
          isDrawer && "h-full",
          className,
        )}
      >
        <WindowContent label={label} isAlert={isAlert}>{children}</WindowContent>
      </Modal>
    </ModalOverlay>
  );
}

interface DialogHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Beside the title, before the close button. */
  action?: ReactNode;
  className?: string;
  /** Under the title, such as the steps of the task. */
  children?: ReactNode;
}

export function DialogHeader({ title, description, action, className, children }: DialogHeaderProps) {
  return (
    <div className={cx("flex shrink-0 items-start gap-3 border-b border-line pt-4 pb-3 ps-5 pe-3", className)}>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
        <Heading slot="title" className="wrap-anywhere text-heading text-balance">{title}</Heading>
        {description && <p className="wrap-anywhere text-body text-pretty text-ink-soft">{description}</p>}
        {children}
      </div>
      {action}
      <IconButton slot="close" icon={RiCloseLine} label="Close" size="small" />
    </div>
  );
}

export function DialogBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("min-h-0 flex-1 overflow-y-auto px-5 py-4", className)}>{children}</div>;
}

export function DialogFooter({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-ground/60 px-5 py-3", className)}>{children}</div>;
}

interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  /** What will happen, and what will not. */
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  isDanger?: boolean;
  isPending?: boolean;
  error?: string;
}

/** Asks before something that is hard to undo. */
export function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  isDanger = false,
  isPending = false,
  error,
}: ConfirmDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      description={description}
      size="small"
      isBusy={isPending}
      isAlert
      footer={
        <>
          {/* The safe choice has focus, so a stray Enter changes nothing. */}
          <Button autoFocus isDisabled={isPending} onPress={onClose}>{cancelLabel}</Button>
          <Button variant={isDanger ? "danger" : "primary"} isPending={isPending} onPress={onConfirm}>{confirmLabel}</Button>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}
