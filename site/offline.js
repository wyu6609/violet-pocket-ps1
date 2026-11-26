import {log,errorText} from "./log.js";

// A full cache and a stored cartridge are both required for a fresh offline navigation.
export function offlineStatus(output) {
  let media, generation = 0;
  const workers = navigator.serviceWorker;
  async function update() {
    const check = ++generation;
    if (!media) { output.textContent = ""; return; }
    if (!media.stored) { output.textContent = "Offline unavailable: disc storage incomplete."; return; }
    if (!workers?.controller) { output.textContent = "Preparing offline player…"; return; }
    const controller = workers.controller;
    const channel = new MessageChannel();
    const state = await new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 5000);
      channel.port1.onmessage = event => { clearTimeout(timeout); resolve(event.data); };
      try { controller.postMessage("offline-status", [channel.port2]); }
      catch { clearTimeout(timeout); resolve(null); }
    });
    channel.port1.close();
    if (check !== generation) return;
    const ready = state?.complete && (!media.bundled || state.disc === media.id);
    output.textContent = ready ? "Ready offline" : "Offline player unavailable.";
    log(ready ? "info" : "warn","Offline readiness",{ready:Boolean(ready)});
  }
  let unavailable = !workers;
  if (workers) {
    workers.addEventListener("controllerchange", update);
    workers.register("./sw.js", {updateViaCache:"none"}).then(reg => {
      const worker = reg.installing;
      worker?.addEventListener("statechange", () => {
        if (worker.state === "redundant" && !workers.controller) {
          unavailable = true;
          if (media) output.textContent = "Offline player unavailable.";
        }
      });
    }).catch(error => {
      unavailable = true;
      if (media && !workers.controller) output.textContent = "Offline player unavailable.";
      log("warn","Offline installation unavailable",{error:errorText(error)});
    });
  }
  return next => {
    media = next;
    if (unavailable && !workers?.controller) {
      generation++;
      output.textContent = media ? "Offline player unavailable." : "";
    } else update();
  };
}
