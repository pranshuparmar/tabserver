// The virtual PC. The snapshot builder and the browser must describe exactly the
// same hardware, or a saved state will not restore, so both use this function.
export function machineOptions(extra) {
  return {
    memory_size: 128 * 1024 * 1024,
    vga_memory_size: 2 * 1024 * 1024,
    net_device: { type: 'virtio', relay_url: 'fetch', mtu: 1500 },
    // Otherwise a restored guest gets mail addressed to a network card it never had.
    preserve_mac_from_state_image: true,
    virtio_console: true,
    disable_keyboard: true,
    disable_mouse: true,
    disable_speaker: true,
    autostart: false,
    ...extra,
  };
}

const encoder = new TextEncoder();

// v86 throws input away when the guest has no buffer free for it, which happens
// after 16 quick keystrokes on a busy machine. So hold it here until there is room.
let pending = [];
let retry;

export function consoleWrite(emulator, text) {
  pending.push(...encoder.encode(text));
  if (!retry) pump(emulator);
}

function pump(emulator) {
  const input = emulator.v86.cpu.devices.virtio_console.virtio.queues[0];
  while (pending.length && input.has_request()) {
    emulator.bus.send('virtio-console0-input-bytes', new Uint8Array(pending.splice(0, 256)));
  }
  retry = pending.length ? setTimeout(pump, 5, emulator) : null;
}

export const consoleBusy = () => pending.length > 0;

/** Forgets input that was meant for a machine that is being replaced. */
export function consoleClear() {
  clearTimeout(retry);
  retry = null;
  pending = [];
}

export const consoleResize = (emulator, cols, rows) =>
  emulator.bus.send('virtio-console0-resize', [cols, rows]);

export const onConsole = (emulator, fn) =>
  emulator.add_listener('virtio-console0-output-bytes', fn);

/** Resolves when the guest's serial port prints `text`. */
export function waitForSerial(emulator, text, ms = 120000) {
  return new Promise((resolve, reject) => {
    let seen = '';
    const done = (fn, value) => {
      clearTimeout(timer);
      emulator.remove_listener('serial0-output-byte', listen);
      fn(value);
    };
    const listen = (byte) => {
      seen = (seen + String.fromCharCode(byte)).slice(-4096);
      if (seen.includes(text)) done(resolve, seen);
    };
    const timer = setTimeout(() => done(reject, new Error(`no "${text}" on the serial port; last output:\n${seen}`)), ms);
    emulator.add_listener('serial0-output-byte', listen);
  });
}
