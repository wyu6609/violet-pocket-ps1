import {discId,openLibrary,transact,read,write,rememberDisc,stateRecord,valid,lockGame} from "./storage.js";
import {launch} from "./engine.js";
import {prepareDisc} from "./bundled-disc.js";
import {controls} from "./input.js";

const $ = id => document.getElementById(id);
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
  for (const key of ["save","pause","speed"]) $(key).disabled = busy || !session;
  $("load").disabled = busy || !session?.slots.manual;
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

function save(slot="auto", existing) {
  const s = session;
  if (!s) return Promise.reject(Error("No active game."));
  // Capture and open the strict IndexedDB transaction before yielding to the browser.
  try {
    const record = existing ? {...existing,time:Date.now()} : stateRecord(s.core.gameManager.getState());
    return write(db,"states",s.key + "/" + slot,record).then(() => {
      s.slots[slot] = record;
      if (session === s) { saveTimes(); buttonState(); }
    });
  } catch (err) { return Promise.reject(err); }
}
function background() {
  const s = session;
  if (!s || s.backgrounded) return;
  s.backgrounded = true;
  releaseKeys();
  s.core.pause();
  buttonState();
  save().then(() => { if (session===s && s.core.paused) status("Paused. Progress saved on this device."); })
    .catch(e => { s.backgrounded = false; status("Background save failed. " + e.message,true); });
}
document.addEventListener("visibilitychange",() => {
  if (document.hidden) background();
  else if (session) session.backgrounded = false;
});
window.addEventListener("pagehide",background);
document.addEventListener("freeze",background);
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
  try {
    lastChoice = item?.choice || "default";
    if (!item) throw Error("The bundled Crash Bandicoot disc is awaiting upload. You can load a local disc now.");
    let file = incoming;
    if (!item.url && !file) file = await read(db,"discs", item.id);
    if (!item.url && !file) throw Error("Choose this disc again to reopen it.");
    const key = ["pcsx-rearmed-4.2.3",item.id,newBios?.id || "hle"].join("/");
    if (old?.key === key) { $("games").value = old.choice; return; }
    unlock = await lockGame(key);
    const saved = {};
    for (const slot of ["manual","auto"]) saved[slot] = await read(db,"states",key + "/" + slot);
    const slots = Object.entries(saved).filter(([,v])=>v).sort((a,b)=>b[1].time-a[1].time);
    const newest = slots.find(([,v])=>valid(v));
    if (slots.length && !newest) throw Error("This game's checkpoints are unreadable. Stored saves have been preserved.");
    if (old) {
      releaseKeys();
      old.core.pause();
      try { await save(); }
      catch(e) { throw Error("Game switch stopped because your progress could not be saved. " + e.message); }
      old.unlock();
      session = null;
    }
    engine?.dispose();
    engine = null;
    saveTimes();
    let prepared;
    $("disc-cache").textContent = "";
    if (item.hashes) {
      screen(item.title, "Checking the saved disc on this device…");
      status("Opening disc…");
      prepared = await prepareDisc(db, item, ({ready,size,downloaded,stored}) => {
        const mb = bytes => Math.round(bytes / 1000000);
        if (ready < size) {
          $("screen-note").textContent = (downloaded ? "Downloading missing disc data" : "Reading saved disc") + " · " + mb(ready) + " / " + mb(size) + " MB ready";
        } else {
          $("disc-cache").textContent = stored < size ? "Part of this disc could not be saved on this device." :
            downloaded ? "Disc saved on this device · " + mb(size) + " MB" : "Disc loaded from this device · " + mb(size) + " MB";
        }
      });
    }
    $("standby").hidden = true;
    status("Starting " + item.title + "…");
    pendingEngine = launch($("mount"),{...item,file,prepared},newBios,volume);
    engine = pendingEngine;
    const core = await pendingEngine.ready;
    if (newest) core.gameManager.loadState(newest[1].bytes);
    session = {core,key,choice:item.choice,slots:saved,unlock,backgrounded:false};
    unlock = null;
    pendingEngine = null;
    fast = false;
    core.gameManager.setFastForwardRatio(2);
    $("games").value = item.choice;
    let message = newest ? (newest[0]==="auto" ? "Latest autosave restored." : "Latest manual save restored.") : "Playing " + item.title + ".";
    if (newest && slots[0]!==newest) message += " The newer checkpoint was unreadable.";
    status(message);
    saveTimes();
    if (document.hidden) background();
    if (incoming) {
      addTitle(item);
      $("games").value=item.choice;
      try { await rememberDisc(db,item,incoming); }
      catch { status(message+" Storage is full. Reimport the disc on your next visit.",true); return; }
    }
    await write(db,"preferences","current",item.choice);
  } catch(e) {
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
  } catch(e) { status(e.message,true); }
  finally { busy=false; buttonState(); }
  if (item) await boot(item,file);
};
$("save").onclick = () => save("manual").then(()=>status("Manual state saved on this device.")).catch(e=>status("Save failed. "+e.message,true));
$("load").onclick = async () => {
  if (busy || !session) return;
  busy=true; buttonState();
  try {
    const record = session.slots.manual;
    if (!valid(record)) throw Error("This manual state is unreadable.");
    releaseKeys();
    session.core.gameManager.loadState(record.bytes);
    await save("auto",record);
    status("Manual state restored.");
  } catch(e) { status(e.message,true); }
  finally { busy=false; buttonState(); }
};
$("pause").onclick = () => {
  const s=session;
  if (!s) return;
  if (s.core.paused) { unlockSound(); s.backgrounded=false; s.core.play(); status("Playing."); }
  else { releaseKeys(); s.core.pause(); save().then(()=>{if(session===s && s.core.paused)status("Paused. Progress saved.");}).catch(e=>status(e.message,true)); }
  buttonState();
};
$("speed").onclick = () => {
  fast=!fast;
  session.core.gameManager.toggleFastForward(fast);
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
  } catch(e) { status(e.message,true); }
};
async function init() {
  try {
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
    $("games").value=choice;
    await boot(byChoice(choice));
  } catch(e) {
    screen("Library unavailable",e.message,true);
    $("retry").onclick=()=>location.reload();
    status("Browser storage or the disc library is unavailable. "+e.message,true);
    buttonState();
  }
}
buttonState();
init();
