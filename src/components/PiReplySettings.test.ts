// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PiReplySettings } from "./PiReplySettings";
import { configStatusFromFrame } from "@/lib/config-status-frame";
import type { ConfigStatus } from "@/state/config-status";

const host = vi.hoisted(() => ({ config: {} as ConfigStatus, api: vi.fn(), dispatch: vi.fn(), instances: [] }));
vi.mock("@/state/store", () => ({ api: host.api }));
vi.mock("@/state/store-select", () => ({
  useStoreSelector: (select: (state: typeof host) => unknown) => select(host),
  useStoreDispatch: () => host.dispatch,
}));

it("keeps the prompts distinct and exposes the configured interval", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    host.config = { chatUpdates: { enabled: true, acknowledgementPrompt: "Hello", progressPrompt: "Progress", intervalMs: 45000 } } as ConfigStatus;
    await act(async () => root.render(createElement(PiReplySettings, { section: "chatUpdates" })));
    expect(Array.from(container.querySelectorAll("textarea"), field => field.value)).toEqual(["Hello", "Progress"]);
    expect(Array.from(container.querySelectorAll<HTMLInputElement>('input[type="number"]'), field => field.value)).toEqual(["45000", "6000"]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("preserves a draft across configuration frames and saves only the edited field", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = async () => act(async () => root.render(createElement(PiReplySettings)));
  try {
    host.config = { smartVoice: { enabled: true, prompt: "Old" } } as ConfigStatus;
    await render();
    const field = container.querySelector("textarea")!;
    expect(field.value).toBe("Old");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Draft");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    host.config = configStatusFromFrame({ ...host.config, smartVoice: { enabled: true, mode: "always", prompt: "Remote" } });
    await render();
    expect(field.value).toBe("Draft");
    host.api.mockResolvedValue({ ...host.config, smartVoice: { ...host.config.smartVoice, prompt: "Draft" } });
    await act(async () => { field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(host.api).toHaveBeenCalledWith("/api/config", { method: "PUT", body: JSON.stringify({ smartVoice: { prompt: "Draft" } }) });
    expect(host.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "configStatus" }));
    await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    expect(host.api).toHaveBeenLastCalledWith("/api/config", { method: "PUT", body: JSON.stringify({ smartVoice: { enabled: false } }) });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
