// Browser live transcription (Web Speech API) for the Epistemy+ demo. Produces a REAL
// transcript from real speech with no backend and no model decision — so the capture →
// transcribe → review loop can be run live from the index page today. It is explicitly
// a DEMO engine (the production path uses the swappable medical model picked in Sprint 0);
// speaker is set manually here because one-mic auto-split needs that model.

export interface LiveSegment {
  text: string;
  speaker: 'professor' | 'student';
}

// Minimal typing for the non-standard SpeechRecognition API (not in TS DOM lib).
interface SRAlt { transcript: string; }
interface SRResult { isFinal: boolean; 0: SRAlt; }
interface SREvent { resultIndex: number; results: ArrayLike<SRResult>; }
interface SRInstance {
  continuous: boolean; interimResults: boolean; lang: string;
  onresult: ((e: SREvent) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
}
type SRConstructor = new () => SRInstance;

function ctor(): SRConstructor | null {
  const w = window as unknown as { SpeechRecognition?: SRConstructor; webkitSpeechRecognition?: SRConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechSupported(): boolean {
  return typeof window !== 'undefined' && ctor() !== null;
}

export class LiveTranscriber {
  private rec: SRInstance | null = null;
  private active = false;
  private speaker: 'professor' | 'student' = 'student';

  setSpeaker(s: 'professor' | 'student'): void {
    this.speaker = s;
  }

  // onFinal fires for each completed utterance (tagged with the current speaker);
  // onInterim streams the in-progress words so the UI shows live text.
  start(onFinal: (seg: LiveSegment) => void, onInterim: (text: string) => void): void {
    const SR = ctor();
    if (!SR) throw new Error('speech recognition not supported in this browser');
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.onresult = (e: SREvent) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const text = r[0].transcript.trim();
          if (text) onFinal({ text, speaker: this.speaker });
        } else {
          interim += r[0].transcript;
        }
      }
      onInterim(interim);
    };
    // The API stops on a pause; keep listening until the operator stops the demo.
    rec.onend = () => { if (this.active) rec.start(); };
    this.rec = rec;
    this.active = true;
    rec.start();
  }

  stop(): void {
    this.active = false;
    this.rec?.stop();
    this.rec = null;
  }
}
