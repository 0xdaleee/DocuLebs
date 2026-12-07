import { useEffect, useState } from 'react';

export interface CameraStreamState {
  stream: MediaStream | null;
  status: 'loading' | 'ready' | 'unavailable';
  errorMessage: string | null;
}

export function useCameraStream(active: boolean): CameraStreamState {
  const [state, setState] = useState<CameraStreamState>({
    stream: null,
    status: active ? 'loading' : 'unavailable',
    errorMessage: null,
  });

  useEffect(() => {
    if (!active) {
      setState({ stream: null, status: 'unavailable', errorMessage: null });
      return;
    }
    setState({ stream: null, status: 'loading', errorMessage: null });
    let cancelled = false;
    let activeStream: MediaStream | null = null;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setState({
          stream: null,
          status: 'unavailable',
          errorMessage:
            'Camera access is unavailable. Allow camera access in browser settings or choose a photo from your device.',
        });
        return;
      }

      try {
        activeStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
          audio: false,
        });
        if (cancelled) {
          activeStream.getTracks().forEach((t) => t.stop());
          return;
        }
        setState({ stream: activeStream, status: 'ready', errorMessage: null });
      } catch {
        if (!cancelled) {
          setState({
            stream: null,
            status: 'unavailable',
            errorMessage:
              'Camera access is unavailable. Allow camera access in browser settings or choose a photo from your device.',
          });
        }
      }
    }

    start();
    return () => {
      cancelled = true;
      activeStream?.getTracks().forEach((t) => t.stop());
    };
  }, [active]);

  return state;
}
