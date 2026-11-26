import {diagnostics,journal} from "./log.js";

const $ = id => document.getElementById(id);
const mb = bytes => (bytes / 1000000).toLocaleString(undefined,{maximumFractionDigits:1}) + " MB";
function describe(entry) {
  return new Date(entry.time).toLocaleString() + " · " + entry.event;
}

export function setupDiagnostics() {
  const panel = $("diagnostics");
  let estimate;
  function storageSummary(disc) {
    const usage = Number.isFinite(estimate?.usage) ? mb(estimate.usage) + " site storage used" :
      Number.isFinite(disc?.storedBytes) ? mb(disc.storedBytes) + " of disc stored" : "Site usage unavailable";
    const quota = estimate?.quota > 0 ? mb(estimate.quota) + " estimated site quota" : "Site quota unavailable";
    return usage + " · " + quota;
  }
  function summary() {
    const {disc,checkpoint,issue} = journal;
    return {
      Player:journal.player,
      Disc:disc ? mb(disc.cachedBytes) + " from device, " + mb(disc.downloadedBytes) + " downloaded" :
        "No bundled disc measured",
      Offline:$("offline-status").textContent || "Checking",
      Checkpoint:checkpoint ? describe(checkpoint) + " (" + checkpoint.fields.slot + ", " + checkpoint.fields.reason + ")" : "None this session",
      Storage:storageSummary(disc),
      "Latest error":issue ? describe(issue) + " · " + (issue.fields.error || issue.fields.stage || "") : "None recorded"
    };
  }
  function render() {
    if (!panel.open) return;
    const list = $("diag-summary");
    list.replaceChildren();
    for (const [name,value] of Object.entries(summary())) {
      const label = document.createElement("dt"), text = document.createElement("dd");
      label.textContent = name;
      text.textContent = value;
      list.append(label,text);
    }
    const events = $("diag-events");
    events.replaceChildren();
    for (const entry of journal.recent.slice(-8).reverse()) {
      const row = document.createElement("li");
      row.textContent = describe(entry);
      events.append(row);
    }
  }
  panel.addEventListener("toggle",async () => {
    if (!panel.open) return;
    render();
    try {
      estimate = await navigator.storage?.estimate?.();
    } catch { estimate = undefined; }
    render();
  });
  diagnostics.addEventListener("change",render);
  new MutationObserver(render).observe($("offline-status"),{childList:true,subtree:true,characterData:true});
  $("copy-report").onclick = async () => {
    const report = ["Violet Pocket PS1",new Date().toISOString(),
      ...Object.entries(summary()).map(([name,value]) => name + ": " + value),
      "",...journal.recent.map(e => new Date(e.time).toISOString() + " " + e.level + " " + e.event + " " + JSON.stringify(e.fields))
    ].join("\n");
    const fallback = $("report-text"), result = $("copy-result");
    try {
      await navigator.clipboard.writeText(report);
      fallback.hidden = true;
      result.textContent = "Report copied.";
    } catch {
      fallback.value = report;
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
      result.textContent = "Select and copy the report below.";
    }
  };
}
