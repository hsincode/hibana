import { afterEach, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SHA = "a".repeat(40);
const ID = "20261224T140023-fad89e";

let server: Bun.TCPSocketListener<undefined> | null = null;
let dir = "";
afterEach(async () => {
  server?.stop(true);
  server = null;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = "";
});

/**
 * Runs the script against a relay that answers each `POST /deploy` with the
 * next entry of `posts` and every poll with a finished deploy. `null` closes
 * the connection without an answer: curl then reports HTTP 000, as it does
 * when the relay is restarting or does not answer in time.
 */
async function deploy(posts: ([status: number, body: unknown] | null)[]) {
  dir = await mkdtemp(join(tmpdir(), "relay-deploy-"));
  // The script waits 10 seconds between attempts; the test does not.
  await writeFile(join(dir, "sleep"), "#!/bin/sh\n");
  await chmod(join(dir, "sleep"), 0o755);
  const requests: string[] = [];
  const relay = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, chunk) {
        const line = chunk.toString().split("\r\n")[0]!;
        // A body that arrives in a chunk of its own is not another request.
        if (!line.endsWith("HTTP/1.1")) return;
        requests.push(line.replace(" HTTP/1.1", ""));
        const answer = line.startsWith("POST ")
          ? (posts.shift() ?? null)
          : ([
              200,
              {
                deployment: {
                  status: "succeeded",
                  steps: [{ name: "ready", ok: true, output: "" }],
                },
              },
            ] as const);
        if (answer) {
          const body = JSON.stringify(answer[1]);
          socket.write(
            `HTTP/1.1 ${answer[0]} X\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
          );
        }
        socket.end();
      },
    },
  });
  server = relay;
  const proc = Bun.spawn(
    ["bash", join(import.meta.dir, "relay-deploy.sh"), SHA],
    {
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        RELAY_URL: `http://127.0.0.1:${relay.port}`,
        RELAY_TOKEN: "hbr_fixture",
        no_proxy: "127.0.0.1",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, code] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  return { out, code, requests };
}

const started = [202, { deployment: { id: ID } }] as [number, unknown];

test("a relay that does not answer, restarts or is busy is asked again", async () => {
  const { out, code, requests } = await deploy([
    null,
    [502, {}],
    [409, { error: "busy" }],
    started,
  ]);
  expect(out).toContain("relay busy or unreachable (000); retrying");
  expect(out).toContain(`deployment ${ID} started for ${SHA}`);
  expect(out).toContain("result: succeeded");
  expect(code).toBe(0);
  expect(requests).toEqual([
    ...Array.from({ length: 4 }, () => "POST /deploy"),
    `GET /deploys/${ID}`,
  ]);
});

test("a refused request fails at once, with the relay's answer", async () => {
  const { out, code, requests } = await deploy([
    [401, { error: "unauthorized" }],
    started,
  ]);
  expect(out).toContain("deploy request failed: HTTP 401");
  expect(out).toContain("unauthorized");
  expect(code).toBe(1);
  expect(requests).toEqual(["POST /deploy"]);
});
