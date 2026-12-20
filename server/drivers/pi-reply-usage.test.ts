import { EventEmitter } from "node:events";
import { createServer, type Socket } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { openPiReply, type ReplyRequest } from "./pi-reply.ts";

vi.mock("node:net", () => ({ createServer: vi.fn(() => ({ listen() {}, on() {}, close() {} })) }));

function fixture() {
  const book = vi.fn();
  const socket = Object.assign(new EventEmitter(), { destroy: vi.fn(), write: vi.fn(), setEncoding() { return this; } });
  let request!: ReplyRequest;
  const host = openPiReply("/fixture", "turn", { check() {}, book }, fn => { request = fn; });
  const connect = vi.mocked(createServer).mock.lastCall![0] as (client: Socket) => void;
  connect(socket as unknown as Socket);
  const receive = (id: number, usage?: unknown) => socket.emit("data", JSON.stringify({ id, model: "fixture/main", text: "SAY: Done.", usage }) + "\n");
  return { host, book, socket, receive, request };
}

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const usage = { input: 60, cacheRead: 30, cacheWrite: 10, output: 5, cost: { total: 0.25 } };

it("accounts for a cancelled reply once without resolving a later voice request", async () => {
  const { host, book, receive, request, socket } = fixture();
  const ack = request({}, "ack", "acknowledge");
  host.cancelUpdate("main-started");
  expect(await ack).toBeUndefined();
  host.settle();
  const voice = request({}, "voice");
  host.closeUnlessSpeaking();
  receive(1, usage);
  receive(1, usage);
  receive(99, usage);
  expect(book).toHaveBeenCalledExactlyOnceWith("fixture/main", { input: 100, cachedInput: 30, output: 5 }, 0.25, "acknowledge");
  expect(socket.destroy).not.toHaveBeenCalled();
  receive(2, { input: 10, output: 1 });
  expect(await voice).toBe("Done.");
  expect(book).toHaveBeenCalledTimes(2);
  expect(book).toHaveBeenLastCalledWith("fixture/main", { input: 10, output: 1 }, undefined, "smart-voice");
  expect(socket.destroy).toHaveBeenCalledOnce();
});

it("revokes delivery before sending cancellation even when usage arrives immediately", async () => {
  const { host, book, receive, request, socket } = fixture();
  const result = request({}, "ack", "acknowledge");
  socket.write.mockImplementationOnce(() => receive(1, usage));
  host.cancelUpdate();
  expect(await result).toBeUndefined();
  expect(book).toHaveBeenCalledOnce();
  host.settle();
  host.closeUnlessSpeaking();
  expect(socket.destroy).toHaveBeenCalledOnce();
});

it("delivers no cancelled text and drains billed progress after the turn ends", async () => {
  const { host, book, receive, request, socket } = fixture();
  const result = request({}, "progress", "progress");
  host.settle();
  host.closeUnlessSpeaking();
  expect(await result).toBeUndefined();
  expect(socket.destroy).not.toHaveBeenCalled();
  receive(1, usage);
  receive(1, usage);
  expect(book).toHaveBeenCalledExactlyOnceWith("fixture/main", { input: 100, cachedInput: 30, output: 5 }, 0.25, "progress");
  expect(socket.destroy).toHaveBeenCalledOnce();
});

it.each(["missing", "zero", "silent"])("bounds cleanup without inventing %s usage", async mode => {
  vi.useFakeTimers();
  const { host, book, receive, request, socket } = fixture();
  const result = request({ timeoutMs: 500 }, "ack", "acknowledge");
  await vi.advanceTimersByTimeAsync(500);
  expect(await result).toBeUndefined();
  host.settle();
  host.closeUnlessSpeaking();
  if (mode !== "silent") receive(1, mode === "zero" ? { input: 0, output: 0 } : undefined);
  await vi.advanceTimersByTimeAsync(1000);
  expect(socket.destroy).toHaveBeenCalledOnce();
  expect(book).not.toHaveBeenCalled();
});
