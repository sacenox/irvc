import { createToaster } from "@ui-sdk/react/toast";

export const toaster = createToaster();

export function toast(text: string) {
  toaster.error(text, { duration: 5000 });
}

export function toastInfo(text: string) {
  toaster.success(text, { duration: 4000 });
}
