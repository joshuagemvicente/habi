import type { ClientFrame, ServiceFrame } from "../../src/core/protocol";
import type { ClientLink, ServiceCore } from "../../src/core/service";

/** A link the test can cut, losing frames in either direction, as a real socket does. */
export function cuttable(service: ServiceCore) {
  const inner = service.connectInMemory({ serialize: true });
  const closers = new Set<(reason?: string) => void>();
  let lose: "requests" | "acks" | null = null;
  let throws = false;
  const link: ClientLink = {
    send(frame: ClientFrame) {
      if (throws) throw new Error("socket is not open");
      if (lose === "requests" && frame.type === "command") return;
      inner.send(frame);
    },
    onFrame: (listener) =>
      inner.onFrame((frame: ServiceFrame) => {
        if (lose !== "acks" || frame.type === "welcome") listener(frame);
      }),
    onClose: (listener) => (
      closers.add(listener),
      () => void closers.delete(listener)
    ),
    close: () => inner.close(),
  };
  return {
    link,
    lose: (what: typeof lose) => (lose = what),
    throw: () => (throws = true),
    cut: () => {
      inner.close();
      [...closers].forEach((l) => l("closed"));
    },
  };
}
