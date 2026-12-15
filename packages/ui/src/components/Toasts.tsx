import { X } from "lucide-react";
import { Toast, ToastClose, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { toaster } from "../lib/toast";

export default function Toasts() {
  return (
    <ToastRegion toaster={toaster} side="top" align="center" expanded className="toast-region">
      {() => (
        <Toast className="toast">
          <ToastTitle className="min-w-0 flex-1" />
          <ToastClose
            aria-label="dismiss notification"
            className="inline-flex size-4 shrink-0 items-center justify-center rounded opacity-70 transition-opacity hover:opacity-100"
          >
            <X size={12} aria-hidden="true" />
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}
