import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** How long a failed or stopped process may take to exit once its pipes are closed. */
const failedSettleLimit = 5000;
/** A request may take a minute plus a second for each mebibyte it sends or may receive. */
const requestLimit = bytes => 60_000 + Math.ceil(bytes / (1024 * 1024)) * 1000;

/** One native publisher process accepts a sequence of bounded headers and binary payloads. */
export function nativeDeliveryLane(cli, command, name, { timeout = requestLimit, settleLimit = failedSettleLimit } = {}) {
  const local = resolve(cli);
  const executable = existsSync(local) ? local : cli;
  const child = spawn(executable, [command], { windowsHide: true });
  const output = child.stdout[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0), diagnostic = "", failure, stop;
  child.stderr.setEncoding("utf8").on("data", chunk => {
    diagnostic += chunk.slice(0, 16384 - diagnostic.length);
  });
  const reported = new Promise(done => child.stderr.once("close", done));
  // A process that never started reports an error and no exit.
  const exited = new Promise(done => { stop = done; });
  child.once("exit", (code, signal) => stop({ code, signal }));
  child.once("error", error => { failure = error; stop({ code: null, signal: null }); });
  child.stdin.on("error", error => { failure ??= error; });

  function diagnosticError(step, { code, signal }, cause = failure) {
    const status = signal ? `signal ${signal}` : `exit code ${code}`;
    const detail = diagnostic.trim() || cause?.message || "No native diagnostic.";
    return Error(`Native ${name} (${executable}, ${command}) ${step} (${status}): ${detail}`, { cause });
  }

  /**
   * The exit status. A process that has failed is stopped if it outlives its closed pipes; one
   * that finished its requests may take as long as it needs to write its results.
   */
  async function ended(failed) {
    const timer = failed ? setTimeout(() => child.kill(), settleLimit) : undefined;
    const status = await exited;
    clearTimeout(timer);
    // Its last diagnostic can arrive after the exit.
    let late;
    await Promise.race([reported, new Promise(done => { late = setTimeout(done, 1000); })]);
    clearTimeout(late);
    return status;
  }

  async function pipeFailure(step, cause) {
    // A rejected request can close stdin before its stderr arrives, especially
    // when a large binary write is still pending. Unread reply bytes would keep
    // the output pipe open, so discard them.
    child.stdin.destroy();
    child.stdout.destroy();
    return diagnosticError(step, await ended(true), cause);
  }

  async function take(length) {
    const chunks = [];
    let remaining = length;
    while (remaining) {
      if (!pending.length) {
        const next = await output.next().catch(async error => { throw await pipeFailure("could not read the reply", error); });
        if (next.done) throw await pipeFailure("exited before completing the reply");
        pending = next.value;
      }
      const count = Math.min(remaining, pending.length);
      chunks.push(pending.subarray(0, count));
      pending = pending.subarray(count);
      remaining -= count;
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length);
  }

  async function invalid(message) {
    // The rest of this reply is unread, so the lane cannot carry another request.
    child.kill();
    await pipeFailure("sent an invalid reply");
    return failure = Error(message);
  }

  return {
    async exchange(description, parts, limit) {
      const header = Buffer.from(JSON.stringify(description));
      const length = Buffer.alloc(4);
      length.writeUInt32LE(header.length);
      // One outstanding request per lane keeps the pipe data in request order.
      const frame = [length, header, ...parts];
      const allowance = timeout(frame.reduce((sum, part) => sum + part.byteLength, limit));
      let expired = false;
      const timer = setTimeout(() => { expired = true; child.kill(); }, allowance);
      try {
        for (const [index, part] of frame.entries()) {
          try {
            await new Promise((done, reject) => child.stdin.write(part, error => error ? reject(error) : done()));
          } catch (error) {
            throw await pipeFailure(`could not write request part ${index + 1}/${frame.length} (${part.byteLength} bytes)`, error);
          }
        }
        const headerLength = (await take(4)).readUInt32LE();
        if (headerLength === 0 || headerLength > 16384) throw await invalid(`Invalid native ${name} reply length.`);
        const response = JSON.parse(await take(headerLength));
        if (!Number.isSafeInteger(response.bytes) || response.bytes < 0 || response.bytes > Math.min(2048 * 1024 * 1024, limit)) {
          throw await invalid(`Invalid native ${name} payload length.`);
        }
        return { response, payload: await take(response.bytes) };
      } catch (error) {
        if (!expired) throw error;
        throw Error(`Native ${name} (${executable}, ${command}) was stopped after ${allowance / 1000} s without completing ${header.toString().slice(0, 240)}.`, { cause: error });
      } finally {
        clearTimeout(timer);
      }
    },
    async close(abort = false) {
      if (abort) child.kill();
      else child.stdin.end();
      child.stdout.destroy();
      const status = await ended(abort || failure !== undefined);
      if (!abort && (failure || status.code !== 0)) throw diagnosticError("failed", status);
    },
  };
}
