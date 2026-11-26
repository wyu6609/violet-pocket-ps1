import {stateRecord,valid} from "./storage.js";

const signature = new TextEncoder().encode("VPS1SAVE");
const prefixLength = signature.length + 4;
const maxHeader = 2048;
const maxState = 64 * 1024 * 1024;

export function downloadCheckpoint(key, title, bytes) {
  const record = stateRecord(bytes);
  const meta = {version:1, key, time:record.time, crc:record.crc, size:bytes.byteLength};
  const header = new TextEncoder().encode(JSON.stringify(meta));
  const prefix = new Uint8Array(prefixLength);
  prefix.set(signature);
  new DataView(prefix.buffer).setUint32(signature.length, header.length, true);
  const blob = new Blob([prefix, header, bytes], {type:"application/octet-stream"});
  const link = document.createElement("a");
  const date = new Date(record.time).toISOString().replace(/[:.]/g,"-");
  link.download = (title || "PlayStation").replace(/[^a-zA-Z0-9 _-]/g,"_").slice(0,60) + "-" + date + ".vps1save";
  link.href = URL.createObjectURL(blob);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  return bytes.byteLength;
}

export async function readBackup(file, key) {
  if (file.size <= prefixLength || file.size > maxState + maxHeader + prefixLength) throw Error("Invalid backup size.");
  const prefix = new Uint8Array(await file.slice(0,prefixLength).arrayBuffer());
  if (!signature.every((b,i) => prefix[i] === b)) throw Error("Choose a Violet Pocket PS1 backup (.vps1save).");
  const length = new DataView(prefix.buffer).getUint32(signature.length,true);
  const start = prefixLength + length;
  if (!length || length > maxHeader || start >= file.size) throw Error("Backup header is incomplete.");
  let meta;
  try { meta = JSON.parse(await file.slice(prefixLength,start).text()); }
  catch { throw Error("Backup header is unreadable."); }
  if (meta?.version !== 1) throw Error("Unsupported backup version.");
  if (meta.key !== key) throw Error("Open the matching game with the same emulator core and BIOS to import this backup.");
  if (meta.size !== file.size-start || meta.size > maxState || !Number.isInteger(meta.crc) ||
      !Number.isSafeInteger(meta.time) || meta.time < 0 || meta.time > 8640000000000000) throw Error("Invalid or incomplete backup.");
  const record = {bytes:new Uint8Array(await file.slice(start).arrayBuffer()), crc:meta.crc, time:meta.time};
  if (!valid(record)) throw Error("Backup checksum failed. The file may be damaged.");
  return record;
}
