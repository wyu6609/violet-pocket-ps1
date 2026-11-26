const blockBytes = 4 * 1024 * 1024;
const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");

export async function discId(file) {
  const blocks = [];
  for (let start = 0; start < file.size; start += blockBytes) {
    const bytes = await file.slice(start, start + blockBytes).arrayBuffer();
    blocks.push(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  }
  const tree = new Uint8Array(blocks.length * 32);
  blocks.forEach((hash, i) => tree.set(hash, i * 32));
  return hex(await crypto.subtle.digest("SHA-256", tree));
}

export function openLibrary() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("violet-pocket-ps1", 1);
    request.onupgradeneeded = () => {
      for (const name of ["states", "discs", "titles", "preferences"]) request.result.createObjectStore(name);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export function transact(db, stores, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = mode === "readwrite" ? db.transaction(stores, mode, {durability:"strict"}) : db.transaction(stores, mode);
    tx.onabort = () => reject(tx.error || Error("The storage transaction was interrupted."));
    const result = action(tx);
    tx.oncomplete = () => resolve(result?.result);
  });
}
export const read = (db, store, key) => transact(db, store, "readonly", tx => tx.objectStore(store).get(key));
export const write = (db, store, key, value) => transact(db, store, "readwrite", tx => tx.objectStore(store).put(value,key));
export function rememberDisc(db, item, file) {
  return transact(db, ["discs","titles"], "readwrite", tx => {
    tx.objectStore("discs").put(file, item.id);
    tx.objectStore("titles").put(item, item.id);
  });
}

const crcTable = Uint32Array.from({length:256}, (_, index) => {
  let crc = index;
  for (let k=0; k<8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});
function checksum(bytes) {
  let crc = -1;
  for (let i=0; i<bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}
export function stateRecord(bytes) {
  if (!ArrayBuffer.isView(bytes) || !bytes.byteLength) throw Error("The emulator returned an empty state.");
  return {bytes, crc:checksum(bytes), time:Date.now()};
}
export function valid(record) {
  return record && ArrayBuffer.isView(record.bytes) && record.bytes.byteLength > 0 && record.crc === checksum(record.bytes);
}
export async function lockGame(id) {
  if (!navigator.locks) return () => {};
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  await new Promise((resolve, reject) => {
    navigator.locks.request("violet-ps1:" + id, {ifAvailable:true}, async lock => {
      if (!lock) return reject(Error("This disc is open in another tab. Close it before continuing here."));
      resolve();
      await hold;
    }).catch(reject);
  });
  return release;
}
