// The bridge releases each parameter touch after 50 ms. Space writes so those
// touch pulses do not overlap. Keep only the latest unsent value per control.
export function createWriteQueue(send, interval = 65) {
  const pending = new Map();
  let timer;
  let busy = false;
  let nextWrite = 0;

  function schedule() {
    if (busy || timer !== undefined || !pending.size) return;
    timer = setTimeout(async () => {
      timer = undefined;
      busy = true;
      const [control, write] = pending.entries().next().value;
      pending.delete(control);
      try {
        await send(control, write);
      } finally {
        nextWrite = performance.now() + interval;
        busy = false;
        schedule();
      }
    }, Math.max(0, nextWrite - performance.now()));
  }

  return {
    add(control, write) {
      pending.set(control, write);
      schedule();
    },
    clear() {
      pending.clear();
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
