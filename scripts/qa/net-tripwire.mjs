// Preloaded into every child process of the capture-tool tests: ANY request to a non-loopback host kills the process immediately.
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  let host = '';
  try {
    host = new URL(typeof input === 'string' ? input : (input.url ?? String(input))).hostname;
  } catch {
    /* not a URL */
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
    process.stderr.write('NET-TRIPWIRE: blocked a non-loopback request\n');
    process.exit(97);
  }
  return real(input, init);
};
