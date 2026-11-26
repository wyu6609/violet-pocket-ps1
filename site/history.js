import {read,write,transact,valid} from "./storage.js";
import {log} from "./log.js";

const interval = 5 * 60 * 1000;
const slotNames = ["past-1","past-2","past-3"];
function entries(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(entry => entry && slotNames.includes(entry.slot) && Number.isFinite(entry.time))
    .sort((a,b) => b.time-a.time).slice(0,slotNames.length);
}
export async function readHistory(db,key) {
  return entries(await read(db,"states",key+"/history"));
}

export async function writeAutosave(db,key,record) {
  const autoKey = key + "/auto", indexKey = key + "/history";
  try {
    return await transact(db,"states","readwrite",tx => {
      const store = tx.objectStore("states");
      const result = {};
      const getIndex = store.get(indexKey);
      getIndex.onsuccess = () => {
        const history = entries(getIndex.result);
        result.result = history;
        if (history.length && record.time < history[0].time + interval) {
          store.put(record,autoKey);
          return;
        }
        const getPrevious = store.get(autoKey);
        getPrevious.onsuccess = () => {
          const previous = getPrevious.result;
          const latest = history[0];
          if (previous && (!latest || previous.time >= latest.time + interval) &&
              previous.time <= record.time && previous.crc !== latest?.crc && valid(previous)) {
            const slot = slotNames.find(name => !history.some(entry => entry.slot === name)) || history.at(-1).slot;
            const next = [{slot,time:previous.time,crc:previous.crc}, ...history.filter(entry => entry.slot !== slot)];
            store.put(previous,key+"/"+slot);
            store.put(next,indexKey);
            result.result = next;
          }
          store.put(record,autoKey);
        };
      };
      return result;
    });
  } catch (error) {
    if (error?.name !== "QuotaExceededError") throw error;
    // If a new historical snapshot won't fit, still try replacing the latest autosave.
    await write(db,"states",autoKey,record);
    log("warn","History skipped",{reason:"quota"});
    return null;
  }
}

export async function latestCheckpoint(db,key,slots,history) {
  const choices = [...Object.entries(slots).filter(([,state]) => state)
    .map(([slot,state]) => ({slot,time:state.time,state})), ...history];
  choices.sort((a,b) => b.time-a.time);
  let discarded = 0;
  for (const choice of choices) {
    const state = choice.state || await read(db,"states",key+"/"+choice.slot);
    if (valid(state)) return {slot:choice.slot,state,discarded};
    discarded++;
    log("warn","Unreadable checkpoint",{slot:choice.slot});
  }
  if (choices.length) throw Error("This game's checkpoints are unreadable. Stored saves have been preserved.");
  return null;
}
