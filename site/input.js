const keys = {ArrowUp:4,ArrowDown:5,ArrowLeft:6,ArrowRight:7,KeyZ:0,KeyX:8,KeyA:1,KeyS:9,KeyQ:10,KeyW:11,Digit1:12,Digit2:13,ShiftLeft:2,ShiftRight:2,Enter:3};
export function controls(getCore) {
  const held = new Map();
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
    held.set(source,index);
    emit(index,true);
  }
  for (const b of buttons) {
    b.onpointerdown = e => {
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      press(e.pointerId,Number(b.dataset.button));
    };
    b.onpointermove = e => {
      if (!b.hasPointerCapture(e.pointerId) || !b.closest(".diamond")) return;
      const hit = document.elementFromPoint(e.clientX,e.clientY)?.closest("[data-button]");
      if (hit && hit.closest(".diamond") === b.closest(".diamond")) press(e.pointerId, Number(hit.dataset.button));
      else lift(e.pointerId);
    };
    b.onpointerup = b.onpointercancel = b.onlostpointercapture = e => lift(e.pointerId);
  }
  window.addEventListener("keydown", e => {
    if (!getCore() || e.ctrlKey || e.metaKey || e.altKey || !(e.code in keys) ||
        e.target.closest("select,input,summary") || (e.code==="Enter" && e.target.closest("button"))) return;
    e.preventDefault();
    press(e.code,keys[e.code]);
  });
  window.addEventListener("keyup", e => lift(e.code));
  const release = () => { for (const src of [...held.keys()]) lift(src); };
  window.addEventListener("blur",release);
  return release;
}
