import {discId,openLibrary,transact,read,write,rememberDisc,stateRecord,valid,lockGame} from "./storage.js";
import {log, errorText} from "./log.js";
import {launch} from "./engine.js";
import {prepareDisc} from "./bundled-disc.js";
import {setupDiagnostics} from "./diagnostics.js";
import {readHistory,writeAutosave,latestCheckpoint} from "./history.js";
import {downloadCheckpoint,readBackup} from "./backups.js";
import {offlineStatus} from "./offline.js";
import {controls} from "./input.js";

const $ = id => document.getElementById(id);
const setOffline = offlineStatus($("offline-status"));
const games = new Map();
const checkpointMs = 10000;
let db, bundled, bios, session, engine, busy = true, lastChoice = "default";
let volume = .65, fast = false;
const releaseKeys = controls(() => session?.core);
function status(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error",error);
}
function screen(title,note,retry=false) {
  $("standby").hidden = false;
  $("screen-title").textContent = title;
  $("screen-note").textContent = note;
  $("retry").hidden = !retry;
}
function buttonState() {
  for (const key of ["games","import","bios-button"]) $(key).disabled = busy;
  for (const key of ["save","pause","speed","export-save","import-save"]) $(key).disabled = busy || !session;
  $("load").disabled = busy || !session?.slots.manual;
  $("history-slot").disabled = $("restore-history").disabled = busy || !session?.history.length;
  $("pause").textContent = session?.core.paused ? "Resume" : "Pause";
  $("speed").setAttribute("aria-pressed",String(fast));
}
function saveTimes() {
  for (const key of ["auto","manual"]) {
    const time = session?.slots[key]?.time;
    $(key+"-time").textContent = time ? new Date(time).toLocaleTimeString([], {hour:"numeric",minute:"2-digit",second:"2-digit"}) : "No save yet";
    $(key+"-time").title = time ? new Date(time).toLocaleString() : "";
  }
}
function historyOptions() {
  const select = $("history-slot");
  const previous = select.selectedOptions[0]?.dataset.time;
  select.replaceChildren();
  for (const entry of session?.history || []) {
    const option = new Option(new Date(entry.time).toLocaleString(),entry.slot);
    option.dataset.time = String(entry.time);
    option.selected = option.dataset.time === previous;
    select.add(option);
  }
  if (!select.length) select.add(new Option("No earlier checkpoints yet",""));
}
function addTitle(item) {
  if (!games.has(item.id)) $("games").add(new Option(item.title,item.id));
  games.set(item.id,item);
}
function unlockSound() {
  const ctx = session?.core.Module.AL?.currentCtx?.audioCtx;
  if (ctx?.state === "suspended") ctx.resume().catch(()=>{});
}
document.addEventListener("pointerdown",unlockSound,{capture:true});
document.addEventListener("keydown",unlockSound,{capture:true});

async function save(slot="auto", reason="periodic", existing) {
  const s = session;
  if (!s) throw Error("No active game.");
  // Capture and open the strict IndexedDB transaction before yielding to the browser.
  try {
    const record = existing ? {...existing,time:Date.now()} : stateRecord(s.core.gameManager.getState());
    let history;
    if (slot === "auto") history = await writeAutosave(db,s.key,record);
    else await write(db,"states",s.key + "/" + slot,record);
    if (history) {
      s.history = history;
      if (session === s) historyOptions();
    }
    s.slots[slot] = record;
    const recovering = s.lastSaveError != null;
    s.lastSaveError = null;
    if (session === s) { saveTimes(); buttonState(); }
    log(reason === "periodic" && !recovering ? "debug" : "info", "Checkpoint saved", {
      slot, reason, bytes:record.bytes.byteLength, recovered:recovering
    });
  } catch (err) {
    const error = errorText(err);
    if (reason !== "periodic" || s.lastSaveError !== error) {
      log("error", "Checkpoint failed", {slot, reason, error});
    }
    s.lastSaveError = error;
    throw err;
  }
}
function background(reason) {
  const s = session;
  if (!s || s.backgrounded) return;
  s.backgrounded = true;
  releaseKeys();
  s.core.pause();
  buttonState();
  log("info", "Emulator paused", {reason});
  save("auto",reason).then(() => { if (session===s && s.core.paused) status("Paused. Progress saved on this device."); })
    .catch(e => { s.backgrounded = false; status("Background save failed. " + e.message,true); });
}
document.addEventListener("visibilitychange",() => {
  if (document.hidden) background("visibilitychange");
  else if (session) session.backgrounded = false;
});
window.addEventListener("pagehide",() => background("pagehide"));
document.addEventListener("freeze",() => background("freeze"));
window.addEventListener("pageshow",() => { if (session && !document.hidden) session.backgrounded=false; });
setInterval(() => {
  const s = session;
  if (!s || busy || s.periodic || s.core.paused || document.hidden) return;
  s.periodic = true;
  save().catch(e=>status("Autosave failed. " + e.message,true)).finally(()=>{s.periodic=false;});
},checkpointMs);

async function boot(item, incoming, newBios=bios) {
  if (busy) return;
  busy = true;
  buttonState();
  let unlock, pendingEngine, old = session;
  let stage = "select disc";
  const source = item?.choice === "default" ? "bundled" : item ? "local" : "missing";
  const startedAt = performance.now();
  log("info", "Boot requested", {source, disc:item?.id?.slice(0,12), format:item?.ext, bios:newBios ? "local" : "built-in"});
  try {
    lastChoice = item?.choice || "default";
    if (!item) throw Error("The bundled Crash Bandicoot disc is awaiting upload. You can load a local disc now.");
    let file = incoming;
    if (!item.url && !file) file = await read(db,"discs", item.id);
    if (!item.url && !file) throw Error("Choose this disc again to reopen it.");
    const key = ["pcsx-rearmed-4.2.3",item.id,newBios?.id || "hle"].join("/");
    if (old?.key === key) { $("games").value = old.choice; log("debug", "Disc already active", {source}); return; }
    stage = "open checkpoints";
    unlock = await lockGame(key);
    const saved = {};
    for (const slot of ["manual","auto"]) saved[slot] = await read(db,"states",key + "/" + slot);
    const history = await readHistory(db,key);
    const newest = await latestCheckpoint(db,key,saved,history);
    if (old) {
      releaseKeys();
      old.core.pause();
      stage = "save before disc switch";
      try { await save("auto","switch"); }
      catch(e) { throw Error("Game switch stopped because your progress could not be saved. " + e.message); }
      old.unlock();
      session = null;
    }
    engine?.dispose();
    engine = null;
    saveTimes();
    historyOptions();
    setOffline(null);
    let discStored = !incoming && !item.url;
    let prepared;
    $("disc-cache").textContent = "";
    if (item.hashes) {
      stage = "prepare bundled disc";
      screen(item.title, "Checking the saved disc on this device…");
      status("Opening disc…");
      prepared = await prepareDisc(db, item, ({ready,size,downloaded,stored}) => {
        const mb = bytes => Math.round(bytes / 1000000);
        if (ready < size) {
          $("screen-note").textContent = (downloaded ? "Downloading missing disc data" : "Reading saved disc") + " · " + mb(ready) + " / " + mb(size) + " MB ready";
        } else {
          discStored = stored === size;
          $("disc-cache").textContent = stored < size ? "Part of this disc could not be saved on this device." :
            downloaded ? "Disc saved on this device · " + mb(size) + " MB" : "Disc loaded from this device · " + mb(size) + " MB";
        }
      });
    }
    $("standby").hidden = true;
    status("Starting " + item.title + "…");
    stage = "start core";
    pendingEngine = launch($("mount"),{...item,file,prepared},newBios,volume, () => {
      status("Emulator runtime error. See the browser console for details.",true);
    });
    engine = pendingEngine;
    const core = await pendingEngine.ready;
    if (newest) {
      stage = "restore checkpoint";
      core.gameManager.loadState(newest.state.bytes);
      log("info", "Checkpoint restored", {slot:newest.slot, reason:"boot", savedAt:newest.state.time});
    }
    session = {core,key,choice:item.choice,slots:saved,history,unlock,backgrounded:false};
    historyOptions();
    unlock = null;
    pendingEngine = null;
    fast = false;
    core.gameManager.setFastForwardRatio(2);
    $("games").value = item.choice;
    const restoredMessage = {auto:"Latest autosave restored.", manual:"Latest manual save restored."};
    let message = newest ? restoredMessage[newest.slot] || "Earlier autosave restored." : "Playing " + item.title + ".";
    if (newest?.discarded) message += " A newer checkpoint was unreadable.";
    status(message);
    log("info", "Emulator running", {source, restoredSlot:newest?.slot || null, bootMs:Math.round(performance.now()-startedAt)});
    saveTimes();
    if (document.hidden) background("hidden at startup");
    if (incoming) {
      addTitle(item);
      $("games").value=item.choice;
      try { await rememberDisc(db,item,incoming); discStored = true; }
      catch (err) { setOffline({stored:false}); log("warn", "Local disc could not be stored", {error:errorText(err)}); status(message+" Storage is full. Reimport the disc on your next visit.",true); return; }
    }
    stage = "store disc selection";
    await write(db,"preferences","current",item.choice);
    setOffline({stored:discStored, bundled:source==="bundled", id:item.id});
  } catch(e) {
    log("error", "Session setup failed", {source, stage, error:errorText(e)});
    if (pendingEngine) { pendingEngine.dispose(); engine=null; }
    if (session) $("games").value=session.choice;
    else screen(item?.title || "Crash Bandicoot",e.message,Boolean(item));
    status(e.message,true);
  } finally {
    unlock?.();
    busy = false;
    buttonState();
  }
}
const byChoice = choice => choice==="default" ? bundled : games.get(choice);
$("games").onchange = () => boot(byChoice($("games").value));
$("retry").onclick = () => boot(byChoice(lastChoice));
$("import").onclick = () => $("file").click();
$("file").onchange = async e => {
  const file = e.target.files[0]; e.target.value="";
  if (!file || busy) return;
  let item;
  busy=true; buttonState();
  try {
    const ext = file.name.split(".").pop().toLowerCase();
    if (!["chd","iso","pbp","bin","zip","7z","exe"].includes(ext) || !file.size) throw Error("Choose a CHD, ISO, PBP, BIN, PS-X EXE, or an archive with one disc.");
    status("Identifying " + file.name + "…");
    const id = await discId(file);
    item = {id,choice:id,title:file.name.replace(/\.[^.]+$/,""),ext};
  } catch(e) { log("error", "Disc import failed", {error:errorText(e)}); status(e.message,true); }
  finally { busy=false; buttonState(); }
  if (item) await boot(item,file);
};
$("save").onclick = () => save("manual","manual").then(()=>status("Manual state saved on this device.")).catch(e=>status("Save failed. "+e.message,true));
$("load").onclick = async () => {
  if (busy || !session) return;
  busy=true; buttonState();
  try {
    const record = session.slots.manual;
    if (!valid(record)) throw Error("This manual state is unreadable.");
    releaseKeys();
    session.core.gameManager.loadState(record.bytes);
    log("info", "Checkpoint restored", {slot:"manual", reason:"manual", savedAt:record.time});
    await save("auto","manual restore",record);
    status("Manual state restored.");
  } catch(e) { log("error", "Manual restore failed", {error:errorText(e)}); status(e.message,true); }
  finally { busy=false; buttonState(); }
};
// Commit the restored state as the new autosave. If the transaction fails, roll back play as well.
async function applyCheckpoint(record, reason) {
  const s = session;
  const wasPlaying = !s.core.paused;
  if (wasPlaying) s.core.pause();
  releaseKeys();
  let previous;
  try {
    previous = Uint8Array.from(s.core.gameManager.getState());
    s.core.gameManager.loadState(record.bytes);
    // The native core consumes a queued load on its next emulation frame.
    // Let it do so even when importing from the pause screen.
    if (!document.hidden) s.core.play();
    await save("auto",reason,record);
    if (!wasPlaying && !document.hidden) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve,150);
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
      });
    }
  } catch (error) {
    if (previous) s.core.gameManager.loadState(previous);
    throw error;
  } finally {
    if (!wasPlaying || document.hidden || s.backgrounded) s.core.pause();
    else if (s.core.paused) s.core.play();
  }
}
$("restore-history").onclick = async () => {
  if (busy || !session) return;
  const selected = $("history-slot").selectedOptions[0];
  const entry = session.history.find(e => e.slot === selected?.value && String(e.time) === selected.dataset.time);
  if (!entry || !window.confirm("Restore the checkpoint from " + new Date(entry.time).toLocaleString() + "?")) return;
  busy = true; buttonState();
  try {
    const record = await read(db,"states",session.key + "/" + entry.slot);
    if (!valid(record) || record.time !== entry.time) throw Error("This recovery point is unreadable or has changed.");
    await applyCheckpoint(record,"history");
    log("info","Checkpoint restored",{slot:entry.slot, reason:"history", savedAt:entry.time});
    status("Earlier autosave restored.");
  } catch (error) {
    log("error","History restore failed",{error:errorText(error)});
    status(error.message,true);
  } finally { busy = false; buttonState(); }
};
$("export-save").onclick = () => {
  if (busy || !session) return;
  try {
    const bytes = downloadCheckpoint(session.key, byChoice(session.choice)?.title,
      session.core.gameManager.getState());
    log("info","Save exported",{bytes});
    status("Save backup exported.");
  } catch (error) {
    log("error","Save export failed",{error:errorText(error)});
    status("Export failed. " + error.message,true);
  }
};
$("import-save").onclick = () => $("backup-file").click();
$("backup-file").onchange = async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (busy || !session || !file) return;
  busy = true; buttonState();
  try {
    const record = await readBackup(file,session.key);
    const when = new Date(record.time).toLocaleString();
    if (!window.confirm("Restore the backup from " + when + "? It will replace the current autosave. Your manual slot is kept.")) return;
    await applyCheckpoint(record,"import");
    log("info","Backup restored",{bytes:record.bytes.byteLength, savedAt:record.time});
    status("Imported backup restored.");
  } catch (error) {
    log("error","Save import failed",{error:errorText(error)});
    status("Import failed. " + error.message,true);
  } finally { busy = false; buttonState(); }
};
$("pause").onclick = () => {
  const s=session;
  if (!s) return;
  if (s.core.paused) { unlockSound(); s.backgrounded=false; s.core.play(); log("info", "Emulator resumed", {reason:"user"}); status("Playing."); }
  else { releaseKeys(); s.core.pause(); log("info", "Emulator paused", {reason:"user"}); save("auto","pause").then(()=>{if(session===s && s.core.paused)status("Paused. Progress saved.");}).catch(e=>status(e.message,true)); }
  buttonState();
};
$("speed").onclick = () => {
  fast=!fast;
  session.core.gameManager.toggleFastForward(fast);
  log("info", "Playback speed changed", {speed:fast ? 2 : 1});
  buttonState();
};
$("volume").oninput = e => {
  volume=Number(e.target.value)/100;
  $("level").value=e.target.value+"%";
  if (session) { session.core.volume=volume; session.core.setVolume(volume); }
};
function showPad(show) {
  if (!show) releaseKeys();
  $("pad").hidden=!show;
  $("pad-toggle").setAttribute("aria-pressed",String(show));
}
showPad(matchMedia("(pointer:coarse)").matches);
$("pad-toggle").onclick=()=>showPad($("pad").hidden);
$("expand").onclick = async () => {
  const player=$("player");
  if (document.fullscreenElement) await document.exitFullscreen();
  else if (player.classList.contains("expanded")) player.classList.remove("expanded");
  else {
    try { await player.requestFullscreen(); }
    catch { player.classList.add("expanded"); }
  }
  syncFullscreen();
};
function syncFullscreen() { $("expand").textContent = document.fullscreenElement || $("player").classList.contains("expanded") ? "Exit fullscreen" : "Fullscreen"; }
document.addEventListener("fullscreenchange",syncFullscreen);

$("bios-button").onclick = ()=>$("bios-file").click();
$("bios-file").onchange = async e => {
  const file=e.target.files[0]; e.target.value="";
  if (!file || busy) return;
  try {
    const name=file.name.toLowerCase();
    if (file.size !== 524288 || !/^(scph(1001|550[012]|7001|101)|psxonpsp660)\.bin$/.test(name)) throw Error("Choose a 512 KiB PS1 BIOS with its original name, such as scph5501.bin.");
    const next={file,name:name==="psxonpsp660.bin" ? "PSXONPSP660.BIN" : name,id:await discId(file)};
    if (session) {
      await boot(byChoice(session.choice),null,next);
      if (!session?.key.endsWith("/"+next.id)) return;
    }
    await write(db,"preferences","bios",next);
    bios=next;
    $("bios-label").textContent="Local BIOS: "+file.name;
    log("info", "Local BIOS selected");
  } catch(e) { log("error", "BIOS import failed", {error:errorText(e)}); status(e.message,true); }
};
async function init() {
  try {
    log("info", "Opening library");
    db=await openLibrary();
    const [titles,current,localBios,res]=await Promise.all([
      transact(db,"titles","readonly",tx=>tx.objectStore("titles").getAll()),
      read(db,"preferences","current"),read(db,"preferences","bios"),fetch("./disc.json",{cache:"no-store"})
    ]);
    if (!res.ok) throw Error("The disc library could not load. Reload to retry.");
    const manifest=await res.json();
    if (manifest) bundled={...manifest,choice:"default",title:"Crash Bandicoot",url:new URL(manifest.url,location.href).href};
    titles.forEach(addTitle);
    bios=localBios;
    if(bios) $("bios-label").textContent="Local BIOS: "+bios.name;
    busy=false;
    const choice=games.has(current)?current:"default";
    log("info", "Library ready", {localDiscs:titles.length, bundledDisc:Boolean(bundled)});
    $("games").value=choice;
    await boot(byChoice(choice));
  } catch(e) {
    log("error", "Library unavailable", {error:errorText(e)});
    screen("Library unavailable",e.message,true);
    $("retry").onclick=()=>location.reload();
    status("Browser storage or the disc library is unavailable. "+e.message,true);
    buttonState();
  }
}
setupDiagnostics();
historyOptions();
buttonState();
init();
