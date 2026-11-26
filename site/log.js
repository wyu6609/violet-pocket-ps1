// Keep console records small. Never pass disc parts, save buffers or the emulator object.
export const diagnostics = new EventTarget();
export const journal = {recent:[], player:"Opening", disc:null, checkpoint:null, issue:null};
const issueKey = "violet-pocket-ps1:last-issue";
try {
  const previous = JSON.parse(sessionStorage.getItem(issueKey));
  if (previous?.level === "error" && typeof previous.event === "string" && previous.fields)
    journal.issue = previous;
} catch { /* Diagnostics still work in memory. */ }

const safeKeys = new Set(["source","slot","reason","stage","error","kind","phase","core","bios","format",
  "restoredSlot","bootMs","bytes","parts","cachedBytes","downloadedBytes","storedBytes","totalBytes",
  "savedAt","speed","ready","recovered","firstPart","localDiscs","bundledDisc","paused"]);

export function log(level, event, details = {}) {
  console[level]("[Violet Pocket PS1] " + event, details);
  if (level === "debug" && event !== "Checkpoint saved") return;
  const fields = {};
  for (const [key,value] of Object.entries(details)) {
    if (!safeKeys.has(key)) continue;
    if (typeof value === "string") fields[key] = value.replace(/(?:https?:|blob:|file:)\S+/gi,"[URL]").slice(0,300);
    else if (typeof value === "boolean" || Number.isFinite(value)) fields[key] = value;
  }
  const entry = {time:Date.now(),level,event,fields};
  if (event === "Boot requested") {
    journal.disc = null;
    journal.checkpoint = null;
    journal.player = "Starting";
  } else if (event === "Disc ready") journal.disc = fields;
  else if (event === "Emulator running" || event === "Emulator resumed") journal.player = "Playing";
  else if (event === "Emulator paused") journal.player = "Paused";
  else if (event === "Session setup failed" || event === "Library unavailable") journal.player = event;
  if (event === "Checkpoint saved" || event === "Checkpoint restored") journal.checkpoint = entry;
  if (level === "error") {
    journal.issue = entry;
    try { sessionStorage.setItem(issueKey,JSON.stringify(entry)); } catch { /* Tab storage is optional. */ }
  }
  const last = journal.recent.at(-1);
  if (level === "debug" && last?.level === "debug" && last.event === event) journal.recent.pop();
  journal.recent.push(entry);
  if (journal.recent.length > 50) journal.recent.shift();
  diagnostics.dispatchEvent(new Event("change"));
}

export function errorText(error) {
  if (typeof error === "string") return error.slice(0, 300);
  const message = typeof error?.message === "string" ? error.message : "";
  return [error?.name, message].filter(Boolean).join(": ").slice(0, 300) || "Unknown error";
}
