// Speaking instead of typing, with the browser's own speech recognition. Words come in twice: as a guess while
// they are being said (`interim`), then settled (`onFinal`). Where the browser has none, `supported` is false and
// the microphone is not offered.
//
// Two things browsers do that would stop it early, handled here:
// - Recognition holds the microphone. Opening it a second time (for a level meter) makes Chrome and Safari end
//   recognition at once, so the meter follows recognition's own sound events instead of the raw audio.
// - Recognition ends by itself after a pause (Chrome), or after each phrase (Safari). While the person has not
//   tapped it off, it starts again, unless it ended on a refusal or kept ending straight away.
import { useCallback, useEffect, useRef, useState } from 'react';

interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onsoundstart: (() => void) | null;
  onsoundend: (() => void) | null;
}

type RecognitionCtor = new () => Recognition;

const Ctor: RecognitionCtor | undefined =
  typeof window === 'undefined'
    ? undefined
    : ((window as unknown as { SpeechRecognition?: RecognitionCtor }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: RecognitionCtor }).webkitSpeechRecognition);

export const BARS = 14;

/** Errors after which starting again would only fail again. */
const FATAL = new Set(['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported', 'network']);

export function useDictation(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0));
  const [problem, setProblem] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  /** True from a tap on until a tap off (or a refusal). */
  const wanted = useRef(false);
  const fatal = useRef<string | null>(null);
  /** When each run started, to notice one that keeps ending at once. */
  const starts = useRef<number[]>([]);
  const sound = useRef(false);
  const final = useRef(onFinal);
  final.current = onFinal;

  // The meter: a bar every 70 ms, taller while recognition hears sound. Recognition gives no level, so this shows
  // that it hears you, not how loud.
  useEffect(() => {
    if (!listening) {
      setLevels(Array(BARS).fill(0));
      return;
    }
    const timer = setInterval(() => {
      setLevels((bars) => [...bars.slice(1), sound.current ? 0.35 + Math.random() * 0.65 : 0.08]);
    }, 70);
    return () => clearInterval(timer);
  }, [listening]);

  const run = useCallback(() => {
    if (!Ctor) return;
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || 'en-US';
    r.onresult = (e) => {
      let guess = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]!;
        const said = result[0].transcript;
        if (result.isFinal) {
          if (said.trim()) final.current(said.trim());
        } else guess += said;
      }
      setInterim(guess.trim());
    };
    r.onsoundstart = () => {
      sound.current = true;
    };
    r.onsoundend = () => {
      sound.current = false;
    };
    r.onerror = (e) => {
      console.debug('dictation:', e.error);
      if (FATAL.has(e.error)) fatal.current = e.error;
    };
    r.onend = () => {
      rec.current = null;
      sound.current = false;
      setInterim('');
      const now = Date.now();
      starts.current = starts.current.filter((t) => now - t < 4000);
      const failed = fatal.current;
      // Ended by itself while wanted: start again, unless refused or it keeps ending straight away.
      if (wanted.current && !failed && starts.current.length < 3) return void run();
      if (wanted.current) {
        setProblem(
          failed === 'not-allowed' || failed === 'service-not-allowed'
            ? 'This browser was not allowed to use the microphone.'
            : failed === 'audio-capture'
              ? 'No microphone was found.'
              : failed === 'network'
                ? 'Speech recognition could not reach its service.'
                : 'Listening stopped. Try again.',
        );
      }
      wanted.current = false;
      setListening(false);
    };
    rec.current = r;
    starts.current.push(Date.now());
    try {
      r.start();
    } catch {
      // Already started: harmless.
    }
  }, []);

  const start = useCallback(() => {
    if (!Ctor || wanted.current) return;
    setProblem(null);
    fatal.current = null;
    starts.current = [];
    wanted.current = true;
    setListening(true);
    run();
  }, [run]);

  const stop = useCallback(() => {
    wanted.current = false;
    rec.current?.stop();
    if (!rec.current) setListening(false);
  }, []);

  // Never left listening after the panel goes.
  useEffect(
    () => () => {
      wanted.current = false;
      rec.current?.abort();
    },
    [],
  );

  return { supported: Ctor !== undefined, listening, interim, levels, problem, start, stop };
}
