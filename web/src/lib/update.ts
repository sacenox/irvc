const reloadedKey = "irvc.reloadedBuild";

export function canAutoReload(targetBuild: string): boolean {
  if (!targetBuild) return false;
  try {
    return sessionStorage.getItem(reloadedKey) !== targetBuild;
  } catch {
    return true;
  }
}

export function triggerReload(targetBuild: string) {
  try {
    sessionStorage.setItem(reloadedKey, targetBuild);
  } catch {}
  window.location.reload();
}
