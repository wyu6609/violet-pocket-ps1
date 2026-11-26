// Keep console records small. Never pass disc parts, save buffers or the emulator object.
export function log(level, event, details = {}) {
  console[level]("[Violet Pocket PS1] " + event, details);
}

export function errorText(error) {
  if (typeof error === "string") return error.slice(0, 300);
  const message = typeof error?.message === "string" ? error.message : "";
  return [error?.name, message].filter(Boolean).join(": ").slice(0, 300) || "Unknown error";
}
