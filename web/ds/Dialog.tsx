import { RiCloseLine } from "@remixicon/react";
import type { FormEvent, ReactNode } from "react";
import { Dialog as AriaDialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Button, IconButton } from "./Button";
import { cx } from "./cx";
import { Notice } from "./Notice";

const WIDTHS = { small: "max-w-md", medium: "max-w-xl", large: "max-w-4xl" } as const;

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
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable={!isBusy && !isAlert}
      isKeyboardDismissDisabled={isBusy}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 font-sans backdrop-blur-[2px] motion-safe:data-entering:animate-fade-in motion-safe:data-exiting:animate-fade-out"
    >
      <Modal
        className={cx(
          "flex max-h-full w-full flex-col overflow-hidden rounded-panel border border-line bg-surface text-ink shadow-modal motion-safe:data-entering:animate-modal-in motion-safe:data-exiting:animate-modal-out",
          WIDTHS[size],
        )}
      >
        <AriaDialog role={isAlert ? "alertdialog" : "dialog"} className="flex min-h-0 flex-1 flex-col outline-none">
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
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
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
