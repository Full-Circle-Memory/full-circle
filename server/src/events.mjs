// Tiny pub/sub that feeds the UI's server-sent events stream.
import { EventEmitter } from "node:events";
export const bus = new EventEmitter();
bus.setMaxListeners(100);
export const emit = (type, data = {}) => bus.emit("event", { type, data, ts: Date.now() });
