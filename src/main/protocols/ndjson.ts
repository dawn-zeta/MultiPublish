import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { RpcPeer, RpcTransport } from "./rpc.ts";

export const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024;

export interface NdjsonDecoderOptions {
  maxLineBytes?: number;
  onOverflow?: () => void;
}

export class NdjsonDecoder {
  private buffer = "";
  private readonly stringDecoder = new StringDecoder("utf8");
  private readonly maxLineBytes: number;
  private readonly onLine: (line: string) => void;
  private readonly options: NdjsonDecoderOptions;

  constructor(
    onLine: (line: string) => void,
    options: NdjsonDecoderOptions = {},
  ) {
    this.onLine = onLine;
    this.options = options;
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  }

  push(chunk: Buffer | Uint8Array | string): void {
    this.buffer +=
      typeof chunk === "string" ? chunk : this.stringDecoder.write(chunk);
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      if (line.trim()) this.onLine(line);
      index = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > this.maxLineBytes) {
      this.buffer = "";
      this.options.onOverflow?.();
    }
  }

  flush(): void {
    this.buffer += this.stringDecoder.end();
    const line = this.buffer.trim();
    this.buffer = "";
    if (line) this.onLine(line);
  }
}

export function serializeNdjsonMessage(message: unknown): string {
  return JSON.stringify(message) + "\n";
}

export function createStreamTransport(output: Writable): RpcTransport {
  return {
    send(message: unknown) {
      output.write(serializeNdjsonMessage(message));
    },
  };
}

export function attachNdjsonStream(
  peer: RpcPeer,
  input: Readable,
  options: { onInputEnd?: () => void } = {},
): () => void {
  const decoder = new NdjsonDecoder(
    (line) => {
      void peer.handleRawLine(line);
    },
    {
      onOverflow: () => {
        peer.error(null, {
          code: -32700,
          message: "Parse error: message exceeds maximum line length",
        });
      },
    },
  );
  const onData = (chunk: Buffer | string) => decoder.push(chunk);
  const onEnd = () => {
    decoder.flush();
    options.onInputEnd?.();
  };
  input.on("data", onData);
  input.on("end", onEnd);
  if (typeof input.resume === "function") input.resume();
  return () => {
    input.off("data", onData);
    input.off("end", onEnd);
  };
}
