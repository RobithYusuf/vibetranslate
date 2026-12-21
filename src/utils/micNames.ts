// What a microphone's name says about it. Kept apart from the web recorder, which is only
// loaded when it records (see recorder.ts).

// Inputs that capture what the Mac PLAYS, not what the user says: loopback drivers installed
// by screen recorders and meeting apps. Set as the system default input, they gave one user
// recordings of the start chime and background music instead of their voice ("♪", a few
// garbage characters for a 14 s dictation). Deliberately excludes voice processors that DO
// carry the microphone (Krisp, NVIDIA Broadcast...).
const VIRTUAL_INPUT_RE = /blackhole|soundflower|loopback|zoomaudiodevice|zoom audio|background music|vb-cable|vb-audio|cable output|voicemeeter|ishowu|screenflick|camtasia|obs virtual|virtual desktop audio|teams audio|webex audio/i;

export function isVirtualInput(label: string): boolean {
  return VIRTUAL_INPUT_RE.test(label);
}

/** A Mac's own microphone array (MacBook, iMac). See builtInNeedsRawCapture below. */
export function isBuiltInMacMic(label: string): boolean {
  return /^(default - )?(macbook|imac|built-in)/i.test(label.trim()) && !isVirtualInput(label);
}
