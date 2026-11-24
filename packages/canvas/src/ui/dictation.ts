// Speaking instead of typing, with the browser's own speech recognition. Words come in twice: as a guess while
// they are being said (`interim`), then settled (`onFinal`). Where the browser has none, `supported` is false and
// the microphone is not offered. A level, 0 to 1 per bar, drives the small meter while listening.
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
}

type RecognitionCtor = new () => Recognition;

const Ctor: RecognitionCtor | undefined = typeof window === 'undefined' ? undefined : ((window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: RecognitionCtor }).webkitSpeechRecognition);

export const BARS = 14;

export function useDictation(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0));
  const [problem, setProblem] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const meter = useRef<{ stream: MediaStream; ctx: AudioContext; raf: number } | null>(null);
  const final = useRef(onFinal);
  final.current = onFinal;

  const stopMeter = () => {
    const m = meter.current;
    if (!m) return;
    cancelAnimationFrame(m.raf);
    m.stream.getTracks().forEach((t) => t.stop());
    void m.ctx.close();
    meter.current = null;
    setLevels(Array(BARS).fill(0));
  };

  const startMeter = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const history: number[] = Array(BARS).fill(0);
      let last = 0;
      const tick = (t: number) => {
        if (!meter.current) return;
        meter.current.raf = requestAnimationFrame(tick);
        if (t - last < 70) return; // A new bar about 14 times a second, scrolling left.
        last = t;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        history.shift();
        history.push(Math.min(1, Math.sqrt(sum / data.length) * 4));
        setLevels([...history]);
      };
      meter.current = { stream, ctx, raf: requestAnimationFrame(tick) };
    } catch {
      // The meter is a nicety; listening goes on without it.
    }
  };

  const stop = useCallback(() => {
    rec.current?.stop();
  }, []);

  const start = useCallback(() => {
    if (!Ctor || rec.current) return;
    setProblem(null);
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || 'en-US';
    r.onresult = (e) => {
      let guess = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]!;
        const said = result[0].transcript;
        if (result.isFinal) final.current(said.trim());
        else guess += said;
      }
      setInterim(guess.trim());
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setProblem('This browser was not allowed to use the microphone.');
      else if (e.error !== 'no-speech' && e.error !== 'aborted') setProblem('Listening stopped. Try again.');
    };
    r.onend = () => {
      rec.current = null;
      setListening(false);
      setInterim('');
      stopMeter();
    };
    rec.current = r;
    r.start();
    setListening(true);
    void startMeter();
  }, []);

  // Never left listening after the panel goes.
  useEffect(
    () => () => {
      rec.current?.abort();
      stopMeter();
    },
    [],
  );

  return { supported: Ctor !== undefined, listening, interim, levels, problem, start, stop };
}
