registerProcessor('tap', class extends AudioWorkletProcessor {
  process([input]) {
    if (input.length) this.port.postMessage(input.slice(0, 2).map(c => c.slice()));
    return true;
  }
});
