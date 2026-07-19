import { copyFileSync, readFileSync, writeFileSync } from "node:fs";

const handlerPath = ".open-next/server-functions/default/handler.mjs";
const workerPath = ".open-next/worker.js";
const prerenderedIndexPath = ".next/server/app/index.html";
const assetIndexPath = ".open-next/assets/index.html";
const marker = "/* JournalFit OpenNext require shim */";
const staticShellMarker = "/* JournalFit static shell shortcut */";

const shim = `${marker}
import * as nodeAsyncHooks from "node:async_hooks";
import * as nodeBuffer from "node:buffer";
import * as nodeCrypto from "node:crypto";
import * as nodePath from "node:path";
import * as nodeStream from "node:stream";
import * as nodeStreamPromises from "node:stream/promises";
import * as nodeStreamWeb from "node:stream/web";
import * as nodeTimersCompat from "node:timers";
import * as nodeTimersPromises from "node:timers/promises";
import * as nodeUrl from "node:url";
import * as nodeUtil from "node:util";

function unavailableFileRead() {
  throw new Error("File reads are not available in the Cloudflare worker runtime.");
}

const nodeFsShim = {
  appendFileSync() {},
  close() {},
  closeSync() {},
  existsSync() {
    return false;
  },
  fstat() {},
  fstatSync() {
    return undefined;
  },
  lstat() {},
  lstatSync() {
    return undefined;
  },
  mkdirSync() {},
  open() {},
  openSync() {
    return undefined;
  },
  promises: {
    readFile: unavailableFileRead,
    readdir: async () => [],
    stat: async () => undefined,
  },
  readFile: unavailableFileRead,
  readFileSync: unavailableFileRead,
  stat() {},
  statSync() {
    return undefined;
  },
  writeFileSync() {},
};

class WorkerHttpAgent {
  constructor(options = {}) {
    Object.assign(this, options);
  }

  destroy() {}
}

const nodeHttpShim = {
  Agent: WorkerHttpAgent,
  globalAgent: new WorkerHttpAgent(),
};

const nodeOsShim = {
  arch() {
    return "x64";
  },
  cpus() {
    return [];
  },
  endianness() {
    return "LE";
  },
  homedir() {
    return "/";
  },
  platform() {
    return "linux";
  },
  release() {
    return "0.0.0";
  },
  tmpdir() {
    return "/tmp";
  },
  type() {
    return "Cloudflare Workers";
  },
};

const nodeTimersShim = {
  ...nodeTimersCompat,
  clearImmediate:
    nodeTimersCompat.clearImmediate ??
    ((handle) => {
      clearTimeout(handle);
    }),
  setImmediate:
    nodeTimersCompat.setImmediate ??
    ((callback, ...args) => {
      return setTimeout(callback, 0, ...args);
    }),
};

const nodeTimersPromisesShim = {
  ...nodeTimersPromises,
};

const nodeModuleShim = {
  builtinModules: [],
  createRequire() {
    return require;
  },
  Module: class {},
};

function require(specifier) {
  switch (specifier) {
    case "async_hooks":
    case "node:async_hooks":
      return nodeAsyncHooks;
    case "buffer":
    case "node:buffer":
      return nodeBuffer;
    case "crypto":
    case "node:crypto":
      return nodeCrypto;
    case "fs":
    case "node:fs":
      return nodeFsShim;
    case "path":
    case "node:path":
      return nodePath;
    case "stream":
    case "node:stream":
      return nodeStream;
    case "node:stream/promises":
      return nodeStreamPromises;
    case "node:stream/web":
      return nodeStreamWeb;
    case "node:timers":
      return nodeTimersShim;
    case "node:timers/promises":
      return nodeTimersPromisesShim;
    case "url":
    case "node:url":
      return nodeUrl;
    case "util":
    case "node:util":
      return nodeUtil;
    case "os":
    case "node:os":
      return nodeOsShim;
    case "http":
    case "node:http":
    case "https":
    case "node:https":
      return nodeHttpShim;
    case "module":
    case "node:module":
      return nodeModuleShim;
    case "node:inspector":
    case "node:zlib":
    case "vm":
    case "worker_threads":
      return {};
    default:
      throw new Error(\`Dynamic require of "\${specifier}" is not supported in this worker bundle.\`);
  }
}

`;

const fastImmediateMutation =
  'function install(){{debug2?.("installing fast setImmediate patch");let nodeTimers=require("node:timers");globalThis.setImmediate=nodeTimers.setImmediate=patchedSetImmediate,globalThis.clearImmediate=nodeTimers.clearImmediate=patchedClearImmediate;let nodeTimersPromises=require("node:timers/promises");nodeTimersPromises.setImmediate=patchedSetImmediatePromise,process.nextTick=patchedNextTick}}';

const fastImmediateSafePatch =
  'function install(){{debug2?.("installing fast setImmediate patch");globalThis.setImmediate=patchedSetImmediate,globalThis.clearImmediate=patchedClearImmediate,process.nextTick=patchedNextTick}}';

const clientLoaderMutation =
  'function wrapClientComponentLoader(ComponentMod){return"performance"in globalThis?{require:(...args)=>{let startTime=performance.now();clientComponentLoadStart===0&&(clientComponentLoadStart=startTime);try{return clientComponentLoadCount+=1,ComponentMod.__next_app__.require(...args)}finally{clientComponentLoadTimes+=performance.now()-startTime}},loadChunk:(...args)=>{let startTime=performance.now(),result=ComponentMod.__next_app__.loadChunk(...args);return result.finally(()=>{clientComponentLoadTimes+=performance.now()-startTime}),result}}:ComponentMod.__next_app__}';

const clientLoaderSafePatch =
  'function wrapClientComponentLoader(ComponentMod){if(!ComponentMod?.__next_app__)return void 0;return"performance"in globalThis?{require:(...args)=>{let startTime=performance.now();clientComponentLoadStart===0&&(clientComponentLoadStart=startTime);try{return clientComponentLoadCount+=1,ComponentMod.__next_app__.require(...args)}finally{clientComponentLoadTimes+=performance.now()-startTime}},loadChunk:(...args)=>{let startTime=performance.now(),result=ComponentMod.__next_app__.loadChunk(...args);return result.finally(()=>{clientComponentLoadTimes+=performance.now()-startTime}),result}}:ComponentMod.__next_app__}';

let source = readFileSync(handlerPath, "utf8");

if (source.includes(fastImmediateMutation)) {
  source = source.replace(fastImmediateMutation, fastImmediateSafePatch);
} else {
  console.warn("OpenNext fast-setImmediate mutation pattern was not found.");
}

if (source.includes(clientLoaderMutation)) {
  source = source.replace(clientLoaderMutation, clientLoaderSafePatch);
} else if (!source.includes("if(!ComponentMod?.__next_app__)return void 0")) {
  console.warn("OpenNext client component loader pattern was not found.");
}

if (!source.includes(marker)) {
  writeFileSync(handlerPath, shim + source);
} else {
  writeFileSync(handlerPath, source);
}

copyFileSync(prerenderedIndexPath, assetIndexPath);

let workerSource = readFileSync(workerPath, "utf8");
const staticShellPatch = `const url = new URL(request.url);
            ${staticShellMarker}
            if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
                const assetUrl = new URL("/index.html", request.url);
                return env.ASSETS.fetch(new Request(assetUrl, request));
            }
            if (request.method === "GET" && url.pathname === "/favicon.ico") {
                return new Response(null, { status: 204 });
            }
            if (
                request.method === "GET" &&
                (url.pathname.startsWith("/_next/static/") ||
                    url.pathname.startsWith("/icons/") ||
                    url.pathname === "/manifest.webmanifest" ||
                    url.pathname === "/sw.js")
            ) {
                return env.ASSETS.fetch(request);
            }`;

if (!workerSource.includes(staticShellMarker)) {
  workerSource = workerSource.replace("const url = new URL(request.url);", staticShellPatch);
  writeFileSync(workerPath, workerSource);
}
