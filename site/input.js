import {log} from "./log.js";

const keys = {ArrowUp:4,ArrowDown:5,ArrowLeft:6,ArrowRight:7,KeyZ:0,KeyX:8,KeyA:1,KeyS:9,KeyQ:10,KeyW:11,Digit1:12,Digit2:13,ShiftLeft:2,ShiftRight:2,Enter:3};
export function controls(getCore) {
  const held = new Map();
  const gestures = new Map();
  const pad = document.getElementById("pad");
  const buttons = Array.from(document.querySelectorAll("[data-button]"));
  const emit = (index,down) => {
    getCore()?.gameManager.simulateInput(0,index,Number(down));
    buttons.find(b=>Number(b.dataset.button)===index)?.classList.toggle("held",down);
  };
  function lift(source) {
    const index = held.get(source);
    if (index === undefined) return;
    held.delete(source);
    if (![...held.values()].includes(index)) emit(index,false);
  }
  function press(source,index) {
    const core = getCore();
    if (!core || core.paused || held.get(source) === index) return;
    lift(source);
    if (![...held.values()].includes(index)) emit(index,true);
    held.set(source,index);
  }
  function begin(id, button) {
    if (!button || !pad.contains(button)) return false;
    gestures.set(id, button);
    press(id, Number(button.dataset.button));
    return true;
  }
  function move(id, x, y) {
    const origin = gestures.get(id);
    if (!origin) return;
    const hit = document.elementFromPoint(x,y)?.closest("[data-button]");
    const group = origin.closest(".diamond");
    if (hit === origin || (group && hit?.closest(".diamond") === group)) press(id, Number(hit.dataset.button));
    else lift(id);
  }
  function end(id) {
    gestures.delete(id);
    lift(id);
  }
  // A touch stays associated with its original target even after the finger slides off it.
  // Use the browser's active touch list to recover from interrupted or coalesced end events.
  const nativeTouch = "ontouchstart" in window;
  const touchId = touch => "touch:" + touch.identifier;
  function handleTouches(event) {
    let handled = false;
    for (const touch of event.changedTouches) {
      const id = touchId(touch);
      if (event.type === "touchstart") {
        handled = begin(id, touch.target.closest?.("[data-button]")) || handled;
      } else if (gestures.has(id)) {
        handled = true;
        if (event.type === "touchmove") move(id, touch.clientX, touch.clientY);
        else end(id);
      }
    }
    const active = new Set(Array.from(event.touches, touchId));
    for (const id of gestures.keys()) if (typeof id === "string" && !active.has(id)) end(id);
    if (handled && event.cancelable) event.preventDefault();
  }
  if (nativeTouch) {
    pad.addEventListener("touchstart", handleTouches, {passive:false});
    pad.addEventListener("touchmove", handleTouches, {passive:false});
    for (const type of ["touchend","touchcancel"]) window.addEventListener(type, handleTouches, {capture:true,passive:false});
  }
  pad.addEventListener("pointerdown", e => {
    if ((nativeTouch && e.pointerType === "touch") || e.button !== 0) return;
    const button = e.target.closest("[data-button]");
    if (!begin(e.pointerId,button)) return;
    e.preventDefault();
    try { button.setPointerCapture(e.pointerId); } catch {}
  });
  window.addEventListener("pointermove", e => {
    if (!gestures.has(e.pointerId)) return;
    if (!e.buttons && e.pointerType !== "touch") end(e.pointerId);
    else move(e.pointerId,e.clientX,e.clientY);
  },true);
  for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
    window.addEventListener(type, e => end(e.pointerId),true);
  }
  for (const type of ["contextmenu","selectstart","dragstart"]) pad.addEventListener(type,e=>e.preventDefault());
  window.addEventListener("keydown", e => {
    if (!getCore() || e.ctrlKey || e.metaKey || e.altKey || !(e.code in keys) ||
        e.target.closest("select,input,summary") || (e.code==="Enter" && e.target.closest("button"))) return;
    e.preventDefault();
    press(e.code,keys[e.code]);
  });
  window.addEventListener("keyup", e => lift(e.code));
  const release = event => {
    if (held.size) log("debug", "Held controls released", {sources:held.size, reason:event?.type || "player"});
    gestures.clear();
    for (const src of [...held.keys()]) lift(src);
  };
  window.addEventListener("blur",release);
  window.addEventListener("pagehide",release);
  document.addEventListener("visibilitychange",event => { if (document.hidden) release(event); });
  return release;
}
