let audio;
let ready;

export function prepareExportChime() {
  const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Audio) return;
  try {
    audio ??= new Audio();
    // Resume during the click or submit gesture, before saving can take a while.
    if (audio.state !== 'running') ready = audio.resume().catch(() => {});
  } catch {
    // Audio availability should not affect export.
  }
}

export function playExportChime() {
  if (audio?.state === 'running') {
    scheduleChime();
  } else if (ready) {
    const completed = performance.now();
    ready.then(() => {
      // A very short export can finish before the audio device starts.
      if (performance.now() - completed < 1500) scheduleChime();
    });
  }
}

function scheduleChime() {
  if (audio?.state !== 'running') return;
  try {
    const start = audio.currentTime + 0.01;
    for (const [index, frequency] of [660, 880].entries()) {
      const time = start + index * 0.085;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.055, time + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.13);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
      oscillator.start(time);
      oscillator.stop(time + 0.13);
    }
  } catch {
    // The audio device can become unavailable during an export.
  }
}
