import assert from "node:assert/strict";
import { test } from "node:test";
import { ConvertError } from "../../src/errors.ts";
import { speechFfi, speechLoader } from "../../src/media/onnx.ts";

const newer = "D:\\whisper\\bin\\napi-v6\\win32\\x64\\onnxruntime.dll";
const older = "D:\\sherpa\\onnxruntime.dll";
const system = "E:\\Windows\\System32\\onnxruntime.dll";

function windows(events: string[], peers = ["whisper", "parakeet"]) {
  return {
    platform: "win32",
    arch: "x64",
    root: "E:\\Windows",
    transformersInstalled: peers.includes("whisper"),
    resolve(peer: string, dependency: string) {
      if (peer === "@huggingface/transformers") {
        assert.equal(dependency, "onnxruntime-node");
        return peers.includes("whisper") ? "D:\\whisper\\dist\\index.js" : undefined;
      }
      assert.equal(peer, "sherpa-onnx-node");
      assert.equal(dependency, "sherpa-onnx-win-x64");
      return peers.includes("parakeet") ? "D:\\sherpa\\index.js" : undefined;
    },
    load(path: string) {
      events.push(path);
      return true;
    },
    exists(path: string) {
      events.push(path);
      return true;
    },
  };
}

test("packaged runtime loads before either binding alone or in either order (injected Windows loader)", async () => {
  for (const peers of [
    ["parakeet"],
    ["whisper"],
    ["parakeet", "whisper"],
    ["whisper", "parakeet"],
  ]) {
    const events: string[] = [];
    const host = windows(events, peers);
    const loaders = peers.map((name) => speechLoader(async () => events.push(name), host));
    assert.deepEqual(events, []);
    for (const load of loaders) await load();
    assert.deepEqual(
      events,
      peers.flatMap((name) => [peers.includes("whisper") ? newer : older, name]),
    );
  }
});

test("packaged runtime skips unsupported Transformers.js (injected Windows loader)", async () => {
  const events: string[] = [];
  // Both dependencies resolve, but Whisper rejects the installed Transformers.js version.
  const host = { ...windows(events), transformersInstalled: false };
  await speechLoader(async () => events.push("parakeet"), host)();
  assert.deepEqual(events, [older, "parakeet"]);
});

for (const conflict of [true, false]) {
  test(`${conflict ? "unsafe" : "safe"} fallback after preload failures (injected Windows loader)`, async (t) => {
    for (const failure of ["no FFI", "null handle", "loader threw", "unresolved"]) {
      const events: string[] = [];
      const host = windows(events, failure === "unresolved" ? [] : undefined);
      const builtin = t.mock.method(process, "getBuiltinModule", (id: string) => {
        events.push(id);
        if (failure === "no FFI") return undefined;
        return {
          dlopen(library: string) {
            events.push(library);
            if (failure === "loader threw") throw new Error("dlopen failed");
            return {
              functions: {
                LoadLibraryExW(path: Buffer, file: bigint, flags: number) {
                  events.push(path.toString("utf16le"), String(file), String(flags));
                  return 0n;
                },
              },
            };
          },
        };
      });
      host.exists = (path) => {
        events.push(path);
        return conflict;
      };
      const load = speechLoader(async () => events.push("binding"), { ...host, load: undefined });
      const expected: string[] = [];
      if (failure !== "unresolved") expected.push("node:ffi");
      if (failure === "loader threw" || failure === "null handle") expected.push("kernel32.dll");
      if (failure === "null handle") expected.push(newer + "\0", "0", "8");
      expected.push(system);
      if (conflict) {
        await assert.rejects(load(), (error) => {
          assert.ok(error instanceof ConvertError);
          assert.equal(error.code, "unavailable");
          assert.ok(
            error.message.includes(failure !== "unresolved" ? newer : "packaged onnxruntime.dll"),
          );
          assert.ok(error.message.includes(system));
          assert.match(error.message, /26\.1.*--no-experimental-ffi/);
          return true;
        });
      } else {
        await load();
        expected.push("binding");
      }
      builtin.mock.restore();
      assert.deepEqual(events, expected);
    }
  });
}

test("platform guard leaves other hosts lazy and skips runtime resolution (injected platforms)", async () => {
  for (const [platform, arch] of [
    ["linux", "x64"],
    ["darwin", "arm64"],
    ["win32", "arm64"],
  ] as const) {
    const events: string[] = [];
    const load = speechLoader(async () => events.push("binding"), {
      ...windows(events),
      platform,
      arch,
      resolve: () => assert.fail("unexpected peer lookup"),
    });
    assert.deepEqual(events, []);
    await load();
    assert.deepEqual(events, ["binding"]);
  }
});

test("FFI warning is silent and unrelated warnings reach the original handler", (t) => {
  const emit = t.mock.method(process, "emitWarning", () => {});
  speechFfi();
  assert.equal(process.emitWarning, emit);
  assert.equal(emit.mock.callCount(), 0);
  t.mock.method(process, "getBuiltinModule", () => {
    process.emitWarning("Something else", "ExperimentalWarning");
    process.emitWarning("Ordinary warning");
    throw new Error("disabled");
  });
  assert.throws(speechFfi, /disabled/);
  assert.equal(process.emitWarning, emit);
  assert.deepEqual(
    emit.mock.calls.map((call) => call.arguments),
    [["Something else", "ExperimentalWarning"], ["Ordinary warning"]],
  );
});
