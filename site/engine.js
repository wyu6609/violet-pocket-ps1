// Each game owns its iframe, WebAssembly heap, audio context and emulator listeners.
import {upstream} from "./runtime-path.js";
import {log, errorText} from "./log.js";
import {mountDisc} from "./bundled-disc.js";
export function launch(mount, media, bios, volume, onRuntimeError) {
  const frame = document.createElement("iframe");
  frame.src = "./engine.html";
  frame.title = "PlayStation display";
  frame.allow = "autoplay; fullscreen; gamepad";
  let stopped = false;
  let running = false;
  let lastFault;
  let timer;
  let poll;
  let gameURL;
  let biosURL;
  const clear = () => { clearTimeout(timer); clearInterval(poll); };
  const ready = new Promise((resolve,reject) => {
    function failed(message) { clear(); reject(Error(message)); }
    frame.onload = () => {
      if (stopped) return;
      const w = frame.contentWindow;
      function reportFault(kind, error) {
        if (stopped) return;
        const message = errorText(error);
        const fault = [running, kind, message].join(":");
        if (lastFault !== fault) {
          // Mobile WebKit may reject a permission request while the core keeps playing.
          const permissionDenied = running && kind === "unhandled rejection" && error?.name === "NotAllowedError";
          log(permissionDenied ? "warn" : "error", permissionDenied ? "Browser permission denied" : "Core runtime error", {
            kind, phase:running ? "playing" : "startup", error:message
          });
          lastFault = fault;
          if (running && !permissionDenied) onRuntimeError();
        }
      }
      w.addEventListener("error", event => reportFault("exception", event.error || event.message));
      log("info", "Loading emulator core", {core:"pcsx_rearmed"});
      // Blob URLs and an explicit filename also work for a File from the parent realm.
      gameURL = media.file ? w.URL.createObjectURL(media.file) : null;
      Object.assign(w, {
        EJS_player:"#game", EJS_core:"pcsx_rearmed", EJS_gameUrl:gameURL || media.url,
        EJS_gameName:media.id + "." + media.ext,
        EJS_pathtodata:upstream, EJS_startOnLoaded:!media.prepared, EJS_threads:false,
        EJS_color:"#a786da", EJS_volume:volume, EJS_CacheLimit:0,
        EJS_disableAutoLang:false, EJS_noAutoFocus:true,
        EJS_defaultOptions:{"virtual-gamepad":"disabled","menu-bar-button":"hidden"},
        EJS_Buttons:{screenRecord:false}
      });
      if (media.prepared) {
        w.EJS_ready = () => {
          const emulator = w.EJS_emulator;
          emulator.downloadRom = () => {
            emulator.fileName = media.id + "." + media.ext;
            mountDisc(emulator.gameManager.FS, emulator.fileName, media.prepared);
          };
          w.document.querySelector(".ejs_start_button").click();
        };
      }
      if (bios) {
        biosURL = w.URL.createObjectURL(bios.file);
        w.EJS_externalFiles = {["/" + bios.name]:biosURL};
      }
      w.EJS_onGameStart = () => { clear(); running = true; resolve(w.EJS_emulator); };
      w.addEventListener("unhandledrejection", event => {
        reportFault("unhandled rejection", event.reason);
        if (!w.EJS_emulator?.started) failed("The emulator could not open this disc. Check the disc format and BIOS.");
      });
      const script = w.document.createElement("script");
      script.src = upstream + "loader.js";
      script.onerror = () => failed("Emulator download failed. Check your connection and try again.");
      w.document.head.append(script);
      poll = setInterval(() => {
        if (w.EJS_emulator?.failedToStart) failed(w.EJS_emulator.textElem?.textContent || "The disc could not start.");
      }, 350);
    };
    timer = setTimeout(() => failed("Disc loading timed out. Check your connection or try a compressed CHD."), 240000);
    mount.replaceChildren(frame);
  });
  return {ready, dispose() {
    stopped = true;
    clear();
    const core = frame.contentWindow?.EJS_emulator;
    if (core?.started) {
      core.pause();
      try { core.gameManager.saveSaveFiles(); }
      catch (err) { log("warn", "Core save-file flush failed", {error:errorText(err)}); }
      try { core.Module.AL?.currentCtx?.audioCtx?.close()?.catch(()=>{}); } catch {}
    }
    frame.remove();
    if (gameURL) URL.revokeObjectURL(gameURL);
    if (biosURL) URL.revokeObjectURL(biosURL);
  }};
}
