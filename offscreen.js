const SOUND_PRESETS = {
  soft: [
    { frequency: 880, duration: 0.14, gap: 0.02 }
  ],
  double: [
    { frequency: 880, duration: 0.12, gap: 0.08 },
    { frequency: 1046, duration: 0.12, gap: 0.02 }
  ],
  alert: [
    { frequency: 740, duration: 0.16, gap: 0.05 },
    { frequency: 988, duration: 0.16, gap: 0.05 },
    { frequency: 740, duration: 0.16, gap: 0.02 }
  ],
  long: [
    { frequency: 784, duration: 0.38, gap: 0.02 }
  ]
};

let audioContext = null;

function getAudioContext() {
  if (!audioContext) {
    audioContext = new AudioContext();
  }
  return audioContext;
}

async function playTone(context, startTime, frequency, duration) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();

  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(frequency, startTime);
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(0.24, startTime + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(startTime);
  oscillator.stop(startTime + duration + 0.03);
}

async function playSound(name) {
  const preset = SOUND_PRESETS[name] || SOUND_PRESETS.soft;
  const context = getAudioContext();
  if (context.state === "suspended") await context.resume();

  let cursor = context.currentTime + 0.03;
  for (const tone of preset) {
    await playTone(context, cursor, tone.frequency, tone.duration);
    cursor += tone.duration + (tone.gap || 0.02);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "PAGE_WATCHER_PLAY_SOUND") return undefined;
  playSound(message.sound)
    .then(() => sendResponse({ ok: true }))
    .catch((error) => sendResponse({ ok: false, error: String(error && error.message ? error.message : error) }));
  return true;
});
