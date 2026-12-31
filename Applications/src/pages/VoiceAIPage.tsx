import React, { useEffect, useState } from 'react';
import { saveNeonAccessToken, sb } from '../lib/supabase';

interface VoiceAIPageProps {
  onOpenStudio: () => void;
}

export const VoiceAIPage: React.FC<VoiceAIPageProps> = ({ onOpenStudio }) => {
  const [bottomNavHeight, setBottomNavHeight] = useState(0);
  const [loaded, setLoaded] = useState(false);

  // Keep fresh Neon Auth JWT synced in localStorage for the vajra-ai iframe (read-only queries + staff Gemini RPC)
  useEffect(() => {
    const syncToken = async () => {
      try {
        const { data } = await sb.auth.getSession();
        const tok = data?.session?.access_token;
        if (tok) saveNeonAccessToken(tok);
      } catch {
        // ignore
      }
    };
    syncToken();
    const interval = window.setInterval(syncToken, 4 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, []);

  // Measure the exact ERP bottom navigation height so the Voice AI app sits pixel-perfect flush above it
  useEffect(() => {
    const measure = () => {
      const nav = document.querySelector('[data-vajra-bottom-nav="true"]') as HTMLElement | null;
      if (nav) {
        const rect = nav.getBoundingClientRect();
        setBottomNavHeight(rect.height > 0 ? Math.round(rect.height) : 0);
      } else {
        setBottomNavHeight(0);
      }
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('orientationchange', measure);
    const t = window.setTimeout(measure, 120);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('orientationchange', measure);
      window.clearTimeout(t);
    };
  }, []);

  // Listen for 1-tap AI Photo Studio jump button inside Voice AI topbar
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.data && e.data.type === 'VAJRA_OPEN_STUDIO') {
        onOpenStudio();
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      try {
        (window as unknown as { VajraAndroid?: { stopSpeaking?: () => void; cancelAudioRecording?: () => void; stopLiveSpeech?: () => void } })
          .VajraAndroid?.stopSpeaking?.();
        (window as unknown as { VajraAndroid?: { cancelAudioRecording?: () => void } })
          .VajraAndroid?.cancelAudioRecording?.();
        (window as unknown as { VajraAndroid?: { stopLiveSpeech?: () => void } })
          .VajraAndroid?.stopLiveSpeech?.();
      } catch {
        // ignore
      }
    };
  }, [onOpenStudio]);

  return (
    <div
      className="relative w-full bg-[#060b16] overflow-hidden"
      style={{
        height: bottomNavHeight > 0 ? `calc(100dvh - ${bottomNavHeight}px)` : '100dvh',
      }}
    >
      {!loaded && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-[#060b16] text-slate-300 gap-2.5">
          <div className="w-9 h-9 rounded-full border-2 border-sky-400/30 border-t-sky-400 animate-spin" />
          <div className="text-xs font-bold tracking-wide text-sky-300">Loading VAJRA Voice AI…</div>
        </div>
      )}
      <iframe
        src="./vajra-ai/index.html"
        title="VAJRA Voice AI Assistant"
        onLoad={() => setLoaded(true)}
        allow="microphone; camera; autoplay; clipboard-write"
        className="w-full h-full border-0 block bg-[#060b16]"
      />
    </div>
  );
};
