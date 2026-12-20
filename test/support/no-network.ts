// Preload with `node --import`: every way to open a connection records the attempt on stderr and throws.
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

export interface Attempt {
  api: string;
}

const attempts: Attempt[] = [];
(globalThis as { __networkAttempts?: Attempt[] }).__networkAttempts = attempts;

function trap(api: string): (...args: unknown[]) => never {
  return () => {
    attempts.push({ api });
    process.stderr.write(`NETWORK_ATTEMPT ${api}\n`);
    throw new Error(`network access is disabled: ${api}`);
  };
}

const patch = (target: object, names: string[], prefix: string): void => {
  for (const name of names) {
    Object.defineProperty(target, name, {
      value: trap(`${prefix}.${name}`),
      configurable: true,
      writable: true,
    });
  }
};

patch(net, ["connect", "createConnection"], "net");
patch(net.Socket.prototype, ["connect"], "net.Socket.prototype");
patch(tls, ["connect"], "tls");
patch(http, ["request", "get"], "http");
patch(https, ["request", "get"], "https");
const resolvers = Object.keys(dns).filter((k) => k === "lookup" || k.startsWith("resolve"));
patch(dns, resolvers, "dns");
patch(dns.promises, resolvers, "dns.promises");

Object.defineProperty(globalThis, "fetch", {
  value: trap("fetch"),
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "WebSocket", {
  value: class {
    constructor() {
      trap("WebSocket")();
    }
  },
  configurable: true,
  writable: true,
});
