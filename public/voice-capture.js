class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(1920);
    this.offset = 0;
    this.phase = 0;
    this.ratio = sampleRate / 24000;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    // Carry fractional sampling position across render quanta.
    while (this.phase < input.length) {
      const index = Math.floor(this.phase);
      const next = Math.min(index + 1, input.length - 1);
      this.buffer[this.offset++] = input[index] + (input[next] - input[index]) * (this.phase - index);
      this.phase += this.ratio;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(1920);
        this.offset = 0;
      }
    }
    this.phase -= input.length;
    return true;
  }
}
registerProcessor("voice-capture", VoiceCapture);
