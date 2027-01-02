import { Clip } from './clip.js';

/**
 * Open the microphone and grow a Clip with uncompressed samples until stop().
 * @param live    only look: nothing but the last seconds is kept
 * @param change  optional (rate) => (blocks) => void, which puts sound effects into the samples in place
 * @returns       clip is what to show, raw the untouched recording (the same one without effects)
 */
export async function listen(deviceId, live = false, change) {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('No microphone access here', 'NotAllowedError');
  const stream = await navigator.mediaDevices.getUserMedia({
    // Voice-call processing would reshape the waveform, so ask for the plain signal.
    audio: { deviceId: deviceId ? { exact: deviceId } : undefined, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const context = new AudioContext();
  let node;
  const stop = async () => {
    stream.getTracks().forEach(track => track.stop());
    node?.disconnect();
    if (context.state !== 'closed') await context.close();
  };
  try {
    await context.resume();
    const clip = new Clip(context.sampleRate, 1, live ? 'live' : 'recording', live ? 30 : Infinity);
    const raw = clip, shown = change ? new Clip(context.sampleRate, 1, clip.name, 30) : clip, effect = change?.(context.sampleRate);
    const take = blocks => {
      if (!effect) { clip.append(blocks); return; }
      if (!live) raw.append(blocks);
      const copy = blocks.map(b => b.slice());
      effect(copy); shown.append(copy);
    };
    const source = context.createMediaStreamSource(stream);
    try {
      await context.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
      node = new AudioWorkletNode(context, 'tap', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      node.port.onmessage = e => take(e.data.slice(0, 1));
    } catch { // no worklets in this frame
      node = context.createScriptProcessor(1024, 1, 1);
      node.onaudioprocess = e => take([e.inputBuffer.getChannelData(0)]);
    }
    source.connect(node).connect(context.destination); // the tap outputs silence
    return { clip: shown, raw, live, stop, ended: new Promise(done => { stream.getAudioTracks()[0].onended = done; }) };
  } catch (error) { await stop(); throw error; }
}

export async function decode(file) {
  const context = new OfflineAudioContext(1, 1, 48000);
  const buffer = await context.decodeAudioData(await file.arrayBuffer());
  return Clip.fromAudioBuffer(buffer, file.name.replace(/\.[^.]+$/, '') || 'audio');
}
